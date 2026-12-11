from __future__ import annotations

from pathlib import Path

from decision_plane import FakeTransport
from decision_plane.adapters.hermes import (
    HermesAdapter,
    HermesInstall,
    discover_skill_roster,
)


def fake_install(tmp_path: Path, version: str = "0.15.2") -> HermesInstall:
    site = tmp_path / "lib" / "python3.14" / "site-packages"
    metadata = site / f"hermes_agent-{version}.dist-info" / "METADATA"
    prompt = site / "agent" / "system_prompt.py"
    metadata.parent.mkdir(parents=True)
    prompt.parent.mkdir(parents=True)
    metadata.write_text(f"Name: hermes-agent\nVersion: {version}\n")
    prompt.write_text(
        "def build_system_prompt_parts(agent, system_message=None):\n"
        "    context_parts = []\n"
        "    if system_message is not None:\n"
        "        context_parts.append(system_message)\n"
    )
    return HermesInstall.inspect(tmp_path)


def make_skill(root: Path, name: str, description: str) -> Path:
    path = root / name / "SKILL.md"
    path.parent.mkdir(parents=True)
    path.write_text(
        f'---\nname: {name}\ndescription: "{description}"\n---\n\n# {name}\n'
    )
    return path


def test_inspection_is_read_only_and_pins_the_real_prompt_seam(tmp_path):
    install = fake_install(tmp_path)
    before = install.system_prompt_module.read_bytes()
    assert install.version == "0.15.2" and install.compatible
    assert HermesInstall.inspect(tmp_path).system_prompt_module.read_bytes() == before


def test_adapter_appends_one_line_and_keeps_the_original_prefix(tmp_path):
    install = fake_install(tmp_path)
    skills = tmp_path / "skills"
    make_skill(skills, "docs", "Write and edit documents")
    make_skill(skills, "slides", "Create presentations")
    adapter = HermesAdapter(FakeTransport(seed="hermes"), install)
    base = "Existing Hermes session instruction."
    session = adapter.prepare_session(
        "Make a presentation", skill_roots=[skills], system_message=base
    )
    assert session.system_message.startswith(base + "\n")
    assert len(session.system_message.splitlines()) == 2
    assert session.system_message.splitlines()[-1].startswith("Plane guidance:")
    assert session.roster == {
        "docs": "Write and edit documents", "slides": "Create presentations"
    }


def test_multiline_skill_descriptions_become_one_line(tmp_path):
    skill = tmp_path / "multi" / "SKILL.md"
    skill.parent.mkdir(parents=True)
    skill.write_text(
        "---\nname: multi\ndescription: |\n  First capability.\n  Second capability.\n---\n"
    )
    assert discover_skill_roster([tmp_path]) == {
        "multi": "First capability. Second capability."
    }


def test_adapter_module_does_not_import_the_harness():
    source = Path(__file__).parents[1] / "src/decision_plane/adapters/hermes.py"
    text = source.read_text()
    assert "import run_agent" not in text
    assert "from agent" not in text
