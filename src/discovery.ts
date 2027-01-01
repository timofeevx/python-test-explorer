// Run with the paired Mac's isolated system Python. Read metadata only:
// opening Settings must not execute interpreters found in a checkout.
export const discovery = String.raw`
import os, re, sys, shutil, json, gzip, base64
from pathlib import Path

def scan(root, home, env, system_dirs, framework, system_python):
    found, paths, binaries = [], set(), set()

    def children(folder):
        try:
            return sorted(folder.iterdir())
        except OSError:
            return []

    def executable(path):
        return path.is_file() and os.access(path, os.X_OK)

    def read(path):
        try:
            with path.open(errors="replace") as f:
                return f.read(16384)
        except OSError:
            return ""

    def version(exe, real):
        if str(exe) == "/usr/bin/python3":
            return ".".join(map(str, sys.version_info[:3]))
        cfg = read(exe.parent.parent / "pyvenv.cfg")
        match = re.search(r"(?m)^\s*version(?:_info)?\s*=\s*(\d+\.\d+(?:\.\d+)?)", cfg)
        short = match[1] if match else ""
        if short.count(".") == 2:
            return short
        match = re.search(r"(?:cpython-|/python(?:@[^/]+)?/|/)(3\.\d+\.\d+)(?=[/_-]|$)", str(real))
        if match:
            return match[1]
        for header in (real.parent.parent / "include").glob("python*/patchlevel.h"):
            match = re.search(r'#\s*define\s+PY_VERSION\s+"([^"]+)"', read(header))
            if match:
                return match[1]
        match = re.search(r"python(3\.\d+)", real.name)
        return short or (match[1] if match else "")

    def add(exe, label, virtual=False):
        if exe in paths or not executable(exe):
            return
        real = Path(os.path.realpath(exe))
        if not virtual:
            if real in binaries:
                return
            binaries.add(real)
        paths.add(exe)
        ver = version(exe, real)
        prefix = exe.parent.parent
        has = executable(exe.parent / "pytest")
        if not has and ver:
            minor = ".".join(ver.split(".")[:2])
            has = (prefix / "lib" / ("python"+minor) / "site-packages/pytest/__init__.py").is_file()
        found.append(dict(path=str(exe), label=label, version=ver, pytest=has))

    def environment(folder, label, virtual=True):
        for name in ("python", "python3"):
            exe = folder / "bin" / name
            if executable(exe):
                add(exe, label, virtual)
                return

    for base, prefix in ((root, ""), (root.parent, "../")):
        for name in (".venv", "venv", ".env", "env"):
            environment(base / name, prefix + name)
    for key, source in (("VIRTUAL_ENV","venv"), ("CONDA_PREFIX","conda")):
        if os.path.isabs(env.get(key,"")):
            folder = Path(env[key])
            environment(folder, source+" · "+folder.name)
    for cache in (home/"Library/Caches/pypoetry/virtualenvs", home/".cache/pypoetry/virtualenvs"):
        for folder in sorted(children(cache), key=lambda p: not p.name.lower().startswith(root.name.lower())):
            environment(folder, "poetry · "+folder.name)
    conda = [home/name for name in ("miniconda3","anaconda3","miniforge3","mambaforge",".conda")]
    conda.extend([Path("/opt/homebrew/Caskroom/miniconda/base"), Path("/opt/miniconda3")])
    if env.get("CONDA_ROOT"):
        conda.insert(0, Path(env["CONDA_ROOT"]))
    for base in conda:
        for folder in children(base/"envs"):
            environment(folder, "conda · "+folder.name)
        if (base/"conda-meta").is_dir():
            environment(base, "conda · base")
    for base in (env.get("WORKON_HOME"), home/".virtualenvs"):
        if base:
            for folder in children(Path(base)):
                environment(folder, "venv · "+folder.name)
    for folder in reversed(children(Path(env.get("PYENV_ROOT") or home/".pyenv")/"versions")):
        environment(folder, "pyenv · "+folder.name, (folder/"pyvenv.cfg").exists())
        for venv in children(folder/"envs"):
            environment(venv, "pyenv · "+venv.name)
    uv = Path(env.get("UV_PYTHON_INSTALL_DIR") or home/".local/share/uv/python")
    numeric = lambda p: tuple(map(int,re.findall(r"\d+",p.name)))
    for folder in sorted(sorted(children(uv), key=numeric, reverse=True), key=lambda p:p.is_symlink()):
        match = re.match(r"(cpython|pypy|graalpy)-(\d+\.\d+(?:\.\d+)?)", folder.name)
        name = folder.name
        if match:
            name = ("" if match[1]=="cpython" else match[1]+" ")+match[2]
        environment(folder, "uv · "+name, False)
    for base in system_dirs:
        source = "Homebrew" if "homebrew" in str(base) else "Local"
        for exe in sorted(children(base), key=numeric, reverse=True):
            if re.fullmatch(r"python3(?:\.\d+)?",exe.name):
                add(exe, source+" · "+exe.name)
    for folder in sorted(children(framework), key=numeric, reverse=True):
        if re.match(r"^\d+\.\d+",folder.name):
            add(folder/"bin/python3","Python.org · "+folder.name)
    add(system_python,"System · python3")
    extra = shutil.which("python3",path=env.get("PATH",""))
    if extra:
        add(Path(extra),"PATH · python3")
    return found

if __name__ == "__main__":
    result = dict(pythons=scan(Path(sys.argv[1]),Path.home(),os.environ,
        [Path("/opt/homebrew/bin"),Path("/usr/local/bin")],
        Path("/Library/Frameworks/Python.framework/Versions"), Path("/usr/bin/python3")))
`;
