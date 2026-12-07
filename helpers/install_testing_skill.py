"""Install the Testing Skill delivered by this extension into the selected Codex environment."""
import base64
import gzip
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile


def architecture_skill(home, codex):
    relative = Path("skills/arch-thinking-skill/SKILL.md")
    for candidate in [home / ".agents" / relative, codex / relative]:
        if candidate.is_file():
            return str(candidate)
    versions = sorted(codex.glob(
        "plugins/cache/arch-thinking-skill-marketplace/arch-thinking-skill/*/" + relative.as_posix()
    ))
    return str(versions[-1]) if versions else None


def install():
    archive = json.loads(gzip.decompress(base64.b64decode(sys.argv[1])))
    home = Path.home()
    codex = Path(os.environ.get("CODEX_HOME") or (home / ".codex")).expanduser()
    root = codex / "skills"
    target = root / "testing-skill"
    alternate = home / ".agents/skills/testing-skill"
    expected = {key: base64.b64decode(value) for key, value in archive.items()}
    if alternate.exists() and alternate.resolve() != target.resolve():
        raise ValueError("此环境的 .agents/skills 已有 Testing Skill，请先处理同名版本")
    if target.exists() or target.is_symlink():
        if target.is_symlink() or not target.is_dir() or any(
            not (target / name).is_file() or (target / name).read_bytes() != body
            for name, body in expected.items()
        ):
            raise ValueError("此环境已有不同的 Testing Skill，请比较现有版本后再安装")
    else:
        root.mkdir(parents=True, exist_ok=True)
        temp = Path(tempfile.mkdtemp(prefix=".wayfarer-testing-", dir=str(root)))
        try:
            for name, body in expected.items():
                relative = Path(name)
                if relative.is_absolute() or ".." in relative.parts:
                    raise ValueError("无效的技能文件路径")
                file = temp / relative
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(body)
            temp.rename(target)
        finally:
            if temp.exists():
                shutil.rmtree(temp)
    architecture = architecture_skill(home, codex)
    return {"target": str(target), "architecture": architecture}


if __name__ == "__main__":
    print(json.dumps(install(), ensure_ascii=True))
