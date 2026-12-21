"""Enable ACE Flash recipe controls only on a fully repinned catalogue."""

import json
import re
from copy import deepcopy


# Engine: route, runtime package, number of Flash profiles.
ENGINES = {
    "audio.cpp": ("ace_music", "acpp", 3),
    "hotstep": ("flash", "hotstep", 3),
    "acemusic-cpp": ("synth", "acemusic-cpp", 4),
}
OLD_REVISIONS = {"a6aca20a", "ae9df7c0", "d8a79c3e", "8f5717dc"}
RESERVED_NAMES = {
    "auto_duration", "duration_mode", "natural_duration", "target_duration_sec",
    "max_duration_sec", "duration_seconds", "hissy_strength",
}

TIME_CONTROLS = {
    "auto_duration_control": {
        "key": "auto_duration",
        "type": "boolean",
        "default": False,
        "label": {
            "en": "Automatic duration",
            "ru": "Автоматическая длительность",
            "zh": "自动时长",
            "ja": "曲の長さを自動設定",
            "ko": "곡 길이 자동 설정",
            "pt": "Duração automática",
            "hu": "Automatikus időtartam",
            "de": "Automatische Dauer",
            "sl": "Samodejno trajanje",
        },
        "hint": {
            "en": "The model decides when to end the song.",
            "ru": "Модель решает, когда закончить песню.",
            "zh": "由模型决定何时结束歌曲。",
            "ja": "曲をいつ終えるかはモデルが決めます。",
            "ko": "모델이 곡을 언제 끝낼지 결정합니다.",
            "pt": "O modelo decide quando terminar a música.",
            "hu": "A modell dönti el, mikor érjen véget a dal.",
            "de": "Das Modell entscheidet, wann das Lied endet.",
            "sl": "Model odloči, kdaj se pesem konča.",
        },
    },
    "duration_mode_control": {
        "key": "duration_mode",
        "type": "select",
        "options": ["target", "limit"],
        "default": "target",
        "when": {"auto_duration": False},
        "label": {
            "en": "Duration mode",
            "ru": "Режим длительности",
            "zh": "时长模式",
            "ja": "曲の長さの設定モード",
            "ko": "곡 길이 설정 모드",
            "pt": "Modo de duração",
            "hu": "Időtartam beállítási módja",
            "de": "Modus für die Liedlänge",
            "sl": "Način nastavitve trajanja",
        },
    },
}
ACPP_CONTROLS = {"acpp_flash_score_v1": True}
HOTSTEP_CONTROLS = {
    "hot_flash_score_v1": True,
    "hissyfilter_control": {
        "key": "hissy_strength",
        "type": "number",
        "control": "slider",
        "label": {
            "en": "Hissyfilter",
            "ru": "Подавление шипения",
            "zh": "嘶声抑制",
            "ja": "ヒスノイズ抑制",
            "ko": "히스 노이즈 억제",
            "pt": "Redução de chiado",
            "hu": "Sistergéscsökkentés",
            "de": "Rauschunterdrückung",
            "sl": "Dušenje šuma",
        },
        "default": 0,
        "min": 0,
        "max": 1.5,
        "step": 0.05,
    },
}


def validate_runtimes(where, runtimes, files, package, targets, revisions):
    if not isinstance(runtimes, dict) or runtimes.keys() != targets:
        raise ValueError(f"{where}: incomplete or unexpected runtime targets")
    for target, refs in runtimes.items():
        if not isinstance(refs, list) or len(refs) != 1 or not isinstance(refs[0], str):
            raise ValueError(f"{where}: expected one runtime reference for {target}")
        ref = refs[0]
        match = re.fullmatch(rf"recipe-{package}-([0-9a-f]{{8}})-{target}", ref)
        if not match or match[1] in OLD_REVISIONS:
            raise ValueError(f"{where}: invalid or obsolete runtime {ref} for {target}")
        revisions.add(match[1])
        if len(revisions) != 1:
            raise ValueError(f"{where}: mixed runtime revisions at {ref}")
        entry = files.get(ref)
        if not isinstance(entry, dict) or entry.get("kind") != "runtime" or entry.get("unzip_into") != ref:
            raise ValueError(f"{where}: missing or incompatible runtime file {ref}")


def validate_controls(where, profile, controls):
    recipe = profile["recipe"]
    reserved_names = RESERVED_NAMES
    if "acpp_flash_score_v1" in controls:
        if recipe.get("abc") is not False:
            raise ValueError(f"{where}: expected abc = false")
        reserved_names = RESERVED_NAMES | {"abc", "abc_file"}
    if "roles" in profile:
        roles = profile["roles"]
        if not isinstance(roles, dict):
            raise ValueError(f"{where}: expected a roles object")
        for role in roles:
            if role in reserved_names:
                raise ValueError(f"{where}: conflicting role {role!r}")
    fields = recipe.get("fields")
    if not isinstance(fields, list):
        raise ValueError(f"{where}: expected a fields array")
    for field in fields:
        if not isinstance(field, dict) or not isinstance(field.get("key"), str):
            raise ValueError(f"{where}: invalid field")
        for name in ("key", "wire"):
            if name in field and (not isinstance(field[name], str) or field[name] in reserved_names):
                raise ValueError(f"{where}: invalid or conflicting field {name} {field[name]!r}")
    for name in TIME_CONTROLS.keys() | ACPP_CONTROLS.keys() | HOTSTEP_CONTROLS.keys():
        if name not in recipe:
            continue
        # Python equality alone would accept 0 as false and 1 as true.
        if (name not in controls
                or json.dumps(recipe[name], sort_keys=True) != json.dumps(controls[name], sort_keys=True)):
            raise ValueError(f"{where}: incompatible {name}")


def apply_controls(data: dict) -> dict:
    if not isinstance(data, dict) or not all(isinstance(data.get(key), dict) for key in ("sets", "files")):
        raise ValueError("expected catalogue sets and files")
    result = deepcopy(data)
    pending = []
    for engine, (route, package, count) in ENGINES.items():
        profiles = result["sets"].get(engine)
        if not isinstance(profiles, list):
            raise ValueError(f"{engine}: missing profile list")
        controls = TIME_CONTROLS.copy()
        backends = ["cpu", "cuda12", "cuda13", "vulkan"]
        if engine == "audio.cpp":
            controls.update(ACPP_CONTROLS)
        elif engine == "hotstep":
            controls.update(HOTSTEP_CONTROLS)
            backends.append("cuda12-volta")
        targets = {f"{os}-x86_64-{backend}" for os in ("windows", "linux") for backend in backends}
        targets.add("macos-aarch64-metal")
        revisions = set()
        ids = set()
        for profile in profiles:
            if not isinstance(profile, dict):
                raise ValueError(f"{engine}: invalid profile")
            recipe = profile.get("recipe")
            if not isinstance(recipe, dict) or recipe.get("family") != "ace_music":
                continue
            if recipe.get("route") != route:
                continue
            profile_id = profile.get("id")
            if not isinstance(profile_id, str) or not profile_id.strip() or profile_id in ids:
                raise ValueError(f"{engine}: invalid or duplicate profile id {profile_id!r}")
            ids.add(profile_id)
            where = f"{engine}/{profile_id}"
            for name, seconds in (("min_seconds", 1), ("default_seconds", 120), ("max_seconds", 600)):
                if type(recipe.get(name)) is not int or recipe[name] != seconds:
                    raise ValueError(f"{where}: expected {name} = {seconds}")
            validate_runtimes(where, recipe.get("runtimes"), result["files"], package, targets, revisions)
            validate_controls(where, profile, controls)
            pending.append((recipe, controls))
        if len(ids) != count:
            raise ValueError(f"{engine}: expected {count} ACE Flash profiles, found {len(ids)}")
    for recipe, controls in pending:
        recipe.update(deepcopy(controls))
    return result
