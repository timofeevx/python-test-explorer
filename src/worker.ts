import {promisify} from 'node:util'
import {spawn,execFile} from 'node:child_process'
import {createServer, type Socket} from 'node:net'
import {mkdtemp,rm} from 'node:fs/promises'
import {accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename,dirname,join,isAbsolute,relative,resolve} from 'node:path'
import type {OrcaWorkerApi} from 'orca/worker'

const script = `
import sys, json, pytest, os, ast, functools, tokenize

@functools.lru_cache(None)
def definitions(path):
    with tokenize.open(path) as f:
        tree = ast.parse(f.read(), filename=path)
    result = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            start = min([node.lineno] + [d.lineno for d in node.decorator_list])
            for line in range(start, node.lineno + 1):
                result[line] = (node.lineno, node.col_offset + 1)
    return result

def position(item):
    try:
        source, offset, _ = item.location
        if offset is None or offset < 0:
            return None
        path = os.path.abspath(os.path.join(str(item.config.rootpath), source))
        line, column = offset + 1, 1
        if path.endswith('.py'):
            try:
                line, column = definitions(path).get(line, (line, column))
            except (OSError, SyntaxError, UnicodeError, LookupError):
                pass
        return dict(file=path, line=line, column=column)
    except Exception:
        # A custom collector may not provide a Python source location.
        return None

def send(key, status, location=None, timing=None):
    os.write(3, (json.dumps([key,status,location,timing])+chr(10)).encode())
class Reporter:
    def __init__(self):
        self.running = {}

    def pytest_collection_finish(self, session):
        for item in session.items:
            send(item.nodeid, "ready", position(item))
    def pytest_runtest_logstart(self, nodeid, location):
        send(nodeid, "running")
    def pytest_runtest_logfinish(self, nodeid, location):
        send(nodeid, "finished")
    def pytest_runtest_logreport(self, report):
        key = report.nodeid
        status, duration = self.running.get(key, (None, 0))
        duration += report.duration
        if report.failed:
            status = "failed"
        elif status != "failed" and (report.skipped or report.when == "call"):
            status = report.outcome
        if report.when == "teardown":
            self.running.pop(key, None)
            if status in ("passed", "failed", "skipped"):
                send(key, status, timing=[round(duration * 1000), round(report.stop * 1000)])
        else:
            self.running[key] = (status, duration)
sys.exit(pytest.main(sys.argv[1:],plugins=[Reporter()]))
`
const execute = promisify(execFile)
type Position = {file:string,line:number,column:number}
export function positionArgs(file:string, workspace:string, location:Position){
  return ['file','open','--path',file,'--worktree',workspace,'--line',String(location.line),
    '--column',String(location.column),'--focus','--json']
}
// Use macOS Standard Additions without sending automation commands to Finder.
// Pass the folder as an argument, never as AppleScript source.
const folderDialog = `
on run argv
    set promptText to item 1 of argv
    set initialFolder to path to home folder
    try
        set initialFolder to (POSIX file (item 2 of argv)) as alias
    end try
    try
        activate
        set pickedFolder to choose folder with prompt promptText default location initialFolder
        return POSIX path of pickedFolder
    on error number -128
        return ""
    end try
end run
`
export async function chooseFolder(root:string,lang:string,invoke:(cmd:string,args:string[],options:{timeout:number})=>Promise<{stdout:string}>=execute){
  const prompt=lang==='ru'?'Выберите папку проекта':'Choose project folder'
  const {stdout}=await invoke('/usr/bin/osascript',['-e',folderDialog,prompt,isAbsolute(root)?root:'/'],{timeout:110000})
  const path=stdout.replace(/\n$/,'')
  return {path:path ? resolve(path) : null}
}
// Keep symlinks intact: resolving .venv/bin/python would lose the virtual environment.
function isExecutableFile(path:string){
  try{
    if(!isAbsolute(path)||!statSync(path).isFile())return false
    accessSync(path,constants.X_OK)
    return true
  }catch{return false}
}
function safeReaddir(dir:string){
  try{return readdirSync(dir)}catch{return []}
}
function readVenvVersion(venvDir:string){
  try{
    const text=readFileSync(join(venvDir,'pyvenv.cfg'),'utf8')
    return text.match(/^\s*version(?:_info)?\s*=\s*(\d+\.\d+(?:\.\d+)?)/m)?.[1] || ''
  }catch{return ''}
}
function findPythonInBin(binDir:string){
  for(const name of ['python','python3']){
    const candidate=join(binDir,name)
    if(isExecutableFile(candidate))return candidate
  }
  return null
}
export type PythonCandidate = {path:string,label:string,version:string,pytest:boolean}
export function listPythons(
  root:string,
  workspace='',
  options:{home?:string,env?:NodeJS.ProcessEnv,systemDirs?:string[],frameworkDir?:string,systemPython?:string}={}
):PythonCandidate[]{
  const home=options.home ?? homedir()
  const env=options.env ?? process.env
  const results:PythonCandidate[]=[]
  const seenPaths=new Set<string>()
  const seenStandaloneReal=new Set<string>()
  function add(path:string,label:string,version:string,isVenv:boolean){
    const normalized=resolve(path)
    if(seenPaths.has(normalized)||!isExecutableFile(normalized))return
    if(!isVenv){
      let real=normalized
      try{real=realpathSync(normalized)}catch{}
      if(seenStandaloneReal.has(real))return
      seenStandaloneReal.add(real)
    }
    seenPaths.add(normalized)
    results.push({path:normalized,label,version,pytest:isExecutableFile(join(dirname(normalized),'pytest'))})
  }
  function addVenvDir(venvDir:string,label:string){
    const py=findPythonInBin(join(venvDir,'bin'))
    if(py)add(py,label,readVenvVersion(venvDir),true)
  }
  // 1. Project-local virtualenvs (root, workspace, and immediate parent of root)
  const localBases:Array<[string,string]>=[], seenBases=new Set<string>()
  function pushBase(dir:string,prefix:string){
    if(!isAbsolute(dir))return
    const normalized=resolve(dir)
    if(seenBases.has(normalized))return
    seenBases.add(normalized)
    localBases.push([normalized,prefix])
  }
  pushBase(root,'')
  pushBase(workspace,workspace?basename(resolve(workspace))+'/':'')
  if(isAbsolute(root)){
    const parent=dirname(resolve(root))
    if(parent!==resolve(root))pushBase(parent,'../')
  }
  for(const [base,prefix] of localBases){
    for(const name of ['.venv','venv','.env','env']){
      addVenvDir(join(base,name),prefix+name)
    }
  }
  // 2. Active environment variables
  if(env.VIRTUAL_ENV && isAbsolute(env.VIRTUAL_ENV)){
    addVenvDir(env.VIRTUAL_ENV,'venv · '+basename(env.VIRTUAL_ENV))
  }
  if(env.CONDA_PREFIX && isAbsolute(env.CONDA_PREFIX)){
    addVenvDir(env.CONDA_PREFIX,'conda · '+basename(env.CONDA_PREFIX))
  }
  // 3. Poetry virtualenvs (prioritize envs matching project folder name)
  const rootName=isAbsolute(root)?basename(resolve(root)).toLowerCase():''
  for(const poetryDir of [
    join(home,'Library','Caches','pypoetry','virtualenvs'),
    join(home,'.cache','pypoetry','virtualenvs'),
  ]){
    const entries=safeReaddir(poetryDir).sort((a,b)=>{
      const am=rootName && a.toLowerCase().startsWith(rootName)?0:1
      const bm=rootName && b.toLowerCase().startsWith(rootName)?0:1
      return am-bm || a.localeCompare(b)
    })
    for(const name of entries) addVenvDir(join(poetryDir,name),'poetry · '+name)
  }
  // 4. Conda / Mamba / Miniforge
  const condaBases=[
    env.CONDA_ROOT || '',
    join(home,'miniconda3'),
    join(home,'anaconda3'),
    join(home,'miniforge3'),
    join(home,'mambaforge'),
    join(home,'.conda'),
    '/opt/homebrew/Caskroom/miniconda/base',
    '/opt/miniconda3',
  ].filter(Boolean)
  for(const base of condaBases){
    for(const name of safeReaddir(join(base,'envs')).sort()){
      addVenvDir(join(base,'envs',name),'conda · '+name)
    }
    if(existsSync(join(base,'conda-meta'))){
      addVenvDir(base,'conda · base')
    }
  }
  // 5. Virtualenvwrapper
  for(const workon of [env.WORKON_HOME || '',join(home,'.virtualenvs')].filter(Boolean)){
    for(const name of safeReaddir(workon).sort()){
      addVenvDir(join(workon,name),'venv · '+name)
    }
  }
  // 6. pyenv
  const pyenvVersions=join(env.PYENV_ROOT || join(home,'.pyenv'),'versions')
  for(const name of safeReaddir(pyenvVersions).sort().reverse()){
    const dir=join(pyenvVersions,name)
    const py=findPythonInBin(join(dir,'bin'))
    if(py)add(py,'pyenv · '+name,readVenvVersion(dir),existsSync(join(dir,'pyvenv.cfg')))
    for(const envName of safeReaddir(join(dir,'envs')).sort()){
      addVenvDir(join(dir,'envs',envName),'pyenv · '+envName)
    }
  }
  // 7. uv managed Pythons (prefer concrete version directories over alias symlinks)
  const uvDir=env.UV_PYTHON_INSTALL_DIR || join(home,'.local','share','uv','python')
  const uvEntries=safeReaddir(uvDir).map(name=>{
    const full=join(uvDir,name)
    let isLink=false
    try{isLink=lstatSync(full).isSymbolicLink()}catch{}
    return {name,full,isLink}
  }).sort((a,b)=>Number(a.isLink)-Number(b.isLink) || b.name.localeCompare(a.name,undefined,{numeric:true}))
  for(const {name,full} of uvEntries){
    const py=findPythonInBin(join(full,'bin'))
    if(!py)continue
    const m=name.match(/^(cpython|pypy|graalpy)-(\d+\.\d+(?:\.\d+)?)/i)
    const ver=m ? (m[1].toLowerCase()==='cpython'?m[2]:`${m[1]} ${m[2]}`) : name
    add(py,'uv · '+ver,'',false)
  }
  // 8. Homebrew, local, Python.org framework, and system Pythons
  const systemDirs=options.systemDirs ?? ['/opt/homebrew/bin','/usr/local/bin']
  for(const dir of systemDirs){
    const source=dir.includes('homebrew')?'Homebrew':'Local'
    const bins=safeReaddir(dir)
      .filter(name=>/^python3(\.\d+)?$/.test(name))
      .sort((a,b)=>{
        const av=a.includes('.')?0:1, bv=b.includes('.')?0:1
        return av-bv || b.localeCompare(a,undefined,{numeric:true})
      })
    for(const name of bins) add(join(dir,name),`${source} · ${name}`,'',false)
  }
  const frameworkDir=options.frameworkDir ?? '/Library/Frameworks/Python.framework/Versions'
  for(const ver of safeReaddir(frameworkDir).filter(v=>/^\d+\.\d+/.test(v)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))){
    const py=join(frameworkDir,ver,'bin','python3')
    add(py,'Python.org · '+ver,'',false)
  }
  const systemPython=options.systemPython ?? '/usr/bin/python3'
  if(systemPython) add(systemPython,'System · python3','',false)
  return results
}
const pythonMarkers=[
  'pyproject.toml','pytest.ini','.pytest.ini','setup.py','setup.cfg','conftest.py','tox.ini',
  'Pipfile','poetry.lock','uv.lock','requirements.txt','requirements-dev.txt','requirements_dev.txt',
  '.venv','venv',
]
const skipScanDirs=new Set(['.git','node_modules','dist','build','__pycache__','.idea','.vscode'])
function hasPytestFiles(dir:string,depth:number):boolean{
  const entries=safeReaddir(dir).slice(0,200)
  for(const name of entries){
    if(/^(?:test_.*|.*_test|conftest)\.py$/.test(name))return true
  }
  if(depth<=0)return false
  for(const name of entries){
    if(name.startsWith('.')||skipScanDirs.has(name))continue
    const child=join(dir,name)
    try{
      if(statSync(child).isDirectory() && hasPytestFiles(child,depth-1))return true
    }catch{}
  }
  return false
}
export function isPythonProject(root:string):boolean{
  if(!isAbsolute(root))return false
  try{if(!statSync(root).isDirectory())return false}catch{return false}
  for(const marker of pythonMarkers){
    if(existsSync(join(root,marker)))return true
  }
  if(hasPytestFiles(root,0))return true
  for(const dir of ['tests','test']){
    const sub=join(root,dir)
    try{if(statSync(sub).isDirectory() && hasPytestFiles(sub,1))return true}catch{}
  }
  return false
}
export default function activate(orca: OrcaWorkerApi) {
  async function current() {
    const ctx = await orca.host.call('workspace.readContext')
    const {workspaces} = await orca.host.call('workspace.list')
    const local = workspaces.filter(w=>!w.hostId || w.hostId==='local')
    const matches = local.filter(w=>w.name===ctx?.displayName && (!w.branch || w.branch===ctx?.branch))
    return local.find(w=>w.id===ctx?.workspaceId) || (matches.length===1 ? matches[0] : undefined)
  }
  orca.panels.handle('is-python-project',async({root}:any)=>({isPython:isPythonProject(root||'')}))
  orca.panels.handle('list-pythons',async({root,workspace}:any)=>({pythons:listPythons(root||'',workspace||'')}))
  orca.panels.handle('choose-folder',async({root,lang}:any)=>chooseFolder(root,lang))
  orca.panels.handle('root',async()=>({path:(await current())?.path || ''}))
  function canonical(path:string) {
    try { return realpathSync(path) } catch { return resolve(path) }
  }
  orca.panels.handle('open',async({root,id,lang,location}:any)=>{
    const positioned=location && Number.isSafeInteger(location.line) && location.line>0 &&
      Number.isSafeInteger(location.column) && location.column>0 && isAbsolute(location.file)
    const file=canonical(positioned ? location.file : resolve(root,id.split('::')[0]))
    const {workspaces}=await orca.host.call('workspace.list')
    // editor.open expects a path relative to the workspace that owns the file.
    // Nested projects take precedence over a parent directory also open in Orca.
    let target: {workspaceId:string,path:string,depth:number,selector:string} | undefined
    for(const w of workspaces){
      if((w.hostId && w.hostId!=='local') || !isAbsolute(w.path)) continue
      const base=canonical(w.path)
      const path=relative(base,file)
      if(!path || path==='..' || path.startsWith('../') || isAbsolute(path)) continue
      if(!target || base.length>target.depth) target={workspaceId:w.id,path,depth:base.length,
        selector:'path:'+w.path}
    }
    if(!target) throw Error(lang==='ru'
      ? 'Добавьте в Orca локальный проект, содержащий файл '+file
      : 'Add the local project containing this file to Orca: '+file)
    // Opening a file alone can leave its owning window in the background.
    // Keep the resolved destination across the workspace.changed event.
    const {workspaceId, path} = target
    await orca.host.call('workspace.open', {workspaceId})
    if(positioned){
      const cli=process.env.ORCA_CLI_COMMAND || '/Applications/Orca.app/Contents/Resources/bin/orca'
      try{
        const {stdout}=await execute(cli,positionArgs(file,target.selector,location),{timeout:8000})
        if(JSON.parse(stdout).ok)return {opened:true,positioned:true}
      }catch{
        // Preserve ordinary navigation if the installed CLI cannot position the caret.
      }
    }
    return orca.host.call('editor.open', {workspaceId, path})
  })
  // A one-shot local socket lets Orca's terminal display the worker's output.
  // No test paths, Python commands or project text go through the shell.
  async function outputTab(lang:string){
    const w=await current()
    if(!w)throw Error(lang==='ru'?'Откройте локальный проект в Orca':'Open a local project in Orca')
    const dir=await mkdtemp('/tmp/orca-pytest-')
    const path=join(dir,'out')
    const server=createServer()
    let client:Socket|undefined
    let timer:any
    try{
      await new Promise<void>((resolve,reject)=>{
        server.once('error',reject)
        server.listen(path,resolve)
      })
      const connected=new Promise<Socket>(resolve=>{
        server.once('connection',socket=>{
          client=socket
          socket.on('error',()=>socket.destroy())
          resolve(socket)
        })
      })
      const {terminalId}=await orca.host.call('terminal.create',{
        workspaceId:w.id,title:'pytest',command:'/usr/bin/nc -d -U '+path
      })
      await orca.host.call('terminal.focus',{terminalId})
      return await Promise.race([connected,new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(Error(lang==='ru'?'Не удалось подключить вкладку pytest':'Could not connect to the pytest tab')),10000)
      })])
    }catch(e){
      client?.destroy()
      throw e
    }finally{
      clearTimeout(timer)
      server.close()
      await rm(dir,{recursive:true,force:true})
    }
  }
  let opening=false
  let active:any
  let job:Promise<any>
  let serial=0
  orca.panels.handle('wait',async({token,lang}:any)=>{
    if(token!==serial || !job) throw Error(lang==='ru'?'Запуск больше недоступен':'This run is no longer available')
    let timer:any
    try{
      return await Promise.race([job,new Promise(resolve=>{
        timer=setTimeout(()=>resolve({pending:true}),15000)
      })])
    }finally{clearTimeout(timer)}
  })
  orca.panels.handle('stop',async()=>({ok:active?.kill() || false}))
  orca.panels.handle('run',async({root,python,collect,ids,lang}:any)=>{
    if(active||opening) throw Error(lang==='ru'?'pytest уже запущен':'pytest is already running')
    if(!isAbsolute(root)) throw Error(lang==='ru'?'Укажите абсолютный путь к проекту':'Enter an absolute project path')
    const venv=join(root,'.venv/bin/python')
    const uv=['/opt/homebrew/bin/uv','/usr/local/bin/uv'].find(p=>existsSync(p))
    const cmd=python || (existsSync(venv)?venv:uv && existsSync(join(root,'pyproject.toml'))?uv:'python3')
    const args=[...(cmd===uv?['run','--no-sync','python']:[]),'-u','-c',script,
      ...(collect?['-q','--collect-only']:['-vv','-ra']),'--color=no','--tb=short','--',...ids]
    let tab:Socket|undefined
    if(!collect){
      opening=true
      try{tab=await outputTab(lang)}finally{opening=false}
    }
    function write(text:string){
      if(tab?.writable)tab.write(text.replace(/\r/g,' ').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,''))
    }
    write('pytest · '+root+'\n\n')
    try{
      active=spawn(cmd,args,{cwd:root,stdio:['ignore','pipe','pipe','pipe']})
    }catch(e){
      write(String(e)+'\n')
      tab?.end()
      throw e
    }
    const child=active
    const token=++serial
    // Coalesce rapid transitions without delaying the first active test.
    const running=new Set<string>()
    const changed=new Map<string,unknown[]>()
    let timer:any, lastPost=0
    function publish(){
      timer=undefined
      lastPost=Date.now()
      orca.panels.post('pytest.progress',{token,running:[...running],completed:[...changed.values()]} as any)
      changed.clear()
    }
    function schedule(){
      if(timer)return
      const delay=100-(Date.now()-lastPost)
      if(delay<=0)publish()
      else timer=setTimeout(publish,delay)
    }
    job=new Promise<any>((resolve)=>{
      let log='',buffer=''
      const results=new Map<string,string>()
      const locations=new Map<string,Position>()
      const timings=new Map<string,[number,number]>()
      child.stdio[3].setEncoding('utf8').on('data',(s:string)=>{
        const lines=(buffer+s).split('\n')
        buffer=lines.pop()!
        for(const line of lines){
          const [id,status,location,timing]=JSON.parse(line)
          if(status==='running'){running.add(id);schedule();continue}
          if(status==='finished'){if(running.delete(id))schedule();continue}
          if(timing){
            timings.set(id,timing)
            running.delete(id)
            changed.set(id,[id,status,...timing])
            schedule()
          }
          if(location)locations.set(id,location)
          if(results.get(id)!=='failed')results.set(id,status)
        }
      })
      function output(s:string){
        if(collect)log=(log+s).slice(-12000)
        else write(s)
      }
      child.stdout.setEncoding('utf8').on('data',output)
      child.stderr.setEncoding('utf8').on('data',output)
      child.on('error',(e:Error)=>output(e.message+'\n'))
      child.on('close',(code:number|null,signal:string|null)=>{
        clearTimeout(timer)
        active=null
        write(signal?(lang==='ru'?'\nОстановлено · ':'\nStopped · ')+signal+'\n':(lang==='ru'?'\npytest · код выхода ':'\npytest · exit code ')+code+'\n')
        tab?.end()
        resolve({results:[...results].map(([id,status])=>[id,status,locations.get(id)??null,timings.get(id)??null]),log,code,cmd})
      })
    })
    return {token}
  })
}
