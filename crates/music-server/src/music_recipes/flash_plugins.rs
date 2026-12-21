use super::*;

pub(super) const GROUP: &str = "flash_plugins";
const SOLVER: &str = "flash_solver";
const SCHEDULER: &str = "flash_scheduler";
const SHIFT: &str = "flash_shift";
const NATIVE: &str = "native";

#[derive(Deserialize)]
struct Catalogue {
    solvers: Vec<Plugin>,
    schedulers: Vec<Plugin>,
}

#[derive(Deserialize)]
struct Plugin {
    name: String,
    params: Vec<Parameter>,
}

#[derive(Deserialize)]
struct Parameter {
    key: String,
    label: String,
    hint: String,
    default: Value,
    #[serde(flatten)]
    control: Control,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Control {
    Slider { min: f64, max: f64, step: f64 },
    Toggle,
    Select { options: Vec<Choice> },
}

#[derive(Deserialize)]
struct Choice {
    value: String,
}

fn localized(text: [&str; 9]) -> BTreeMap<String, String> {
    ["en", "ru", "zh", "ja", "ko", "de", "pt", "hu", "sl"].into_iter()
        .zip(text).map(|(lang, value)| (lang.into(), value.into())).collect()
}

fn field(key: String, label: BTreeMap<String, String>, hint: BTreeMap<String, String>,
    default: Value, control: Control) -> Field {
    let mut field = Field {
        key, label, hint, default, group: Some(GROUP.into()),
        kind: "boolean".into(), control: None, options: Vec::new(),
        min: None, max: None, step: None, when: BTreeMap::new(), default_when: None,
        session: false, omit_session_value: None, wire: None,
    };
    match control {
        Control::Toggle => {}
        Control::Slider { min, max, step } => {
            field.kind = "number".into();
            field.control = Some("slider".into());
            field.min = Some(min);
            field.max = Some(max);
            field.step = Some(step);
        }
        Control::Select { options } => {
            field.kind = "select".into();
            field.options = options.into_iter().map(|option| option.value).collect();
        }
    }
    field
}

pub(super) fn add_controls(recipe: &mut Recipe) -> anyhow::Result<()> {
    ensure!(recipe.family == "ace_music" && recipe.uses_flash_server(), "Invalid Flash plugin profile");
    ensure!(!recipe.groups.contains_key(GROUP)
        && !recipe.fields.iter().any(|field| field.group.as_deref() == Some(GROUP)),
        "The Flash plugin group is managed by Studio");
    let catalogue: Catalogue = serde_json::from_str(include_str!("../../../../app/services/hotFlashPlugins.json"))?;
    recipe.groups.insert(GROUP.into(), localized([
        "Flash algorithms", "Алгоритмы Flash", "Flash 算法", "Flash アルゴリズム", "Flash 알고리즘",
        "Flash-Algorithmen", "Algoritmos Flash", "Flash algoritmusok", "Algoritmi Flash",
    ]));
    let selector = |plugins: &[Plugin]| Control::Select {
        options: std::iter::once(Choice { value: NATIVE.into() })
            .chain(plugins.iter().map(|plugin| Choice { value: plugin.name.clone() })).collect(),
    };
    recipe.fields.push(field(SOLVER.into(), localized([
        "Solver", "Решатель", "求解器", "ソルバー", "솔버", "Solver", "Solucionador", "Megoldó", "Reševalnik",
    ]), localized([
        "Choose a solver for this run. Native keeps the selected sampler.",
        "Решатель для этой генерации. В режиме native используется выбранный сэмплер.",
        "选择本次生成的求解器。native 保留所选采样器。",
        "今回の生成で使うソルバーです。native では選択したサンプラーを使います。",
        "이번 생성에 사용할 솔버입니다. native는 선택한 샘플러를 사용합니다.",
        "Solver für diesen Durchlauf. Native verwendet den gewählten Sampler.",
        "Solucionador desta geração. Native mantém o amostrador selecionado.",
        "Megoldó ehhez a futtatáshoz. A native a kiválasztott mintavételezőt használja.",
        "Reševalnik za ta zagon. Način native ohrani izbrani vzorčevalnik.",
    ]), json!(NATIVE), selector(&catalogue.solvers)));
    recipe.fields.push(field(SCHEDULER.into(), localized([
        "Scheduler", "Расписание шагов", "调度器", "スケジューラ", "스케줄러",
        "Schrittplan", "Agendador", "Ütemező", "Razporejevalnik",
    ]), localized([
        "Choose how steps are spaced. Native keeps the built-in schedule.",
        "Распределение шагов. Режим native сохраняет штатное расписание.",
        "选择步长分布。native 使用内置调度。",
        "ステップの間隔を選びます。native では標準のスケジュールを使います。",
        "단계 간격을 선택합니다. native는 기본 일정을 사용합니다.",
        "Abstände der Schritte festlegen. Native behält den Standardplan bei.",
        "Escolha o espaçamento dos passos. Native mantém o agendamento padrão.",
        "A lépések eloszlása. A native megtartja a beépített ütemezést.",
        "Izberite razmik med koraki. Način native ohrani vgrajeni razpored.",
    ]), json!(NATIVE), selector(&catalogue.schedulers)));
    recipe.fields.push(field(SHIFT.into(), localized([
        "Schedule shift", "Сдвиг расписания", "调度偏移", "スケジュールのシフト", "일정 이동",
        "Zeitverschiebung", "Deslocamento do agendamento", "Ütemezés eltolása", "Zamik razporeda",
    ]), localized([
        "Shift the steps only for a custom scheduler. 1 leaves them unchanged.",
        "Сдвиг шагов только для нештатного расписания. 1 — без сдвига.",
        "仅对自定义调度器偏移步长。1 表示不偏移。",
        "標準以外のスケジューラでのみステップをずらします。1 で変更なし。",
        "사용자 지정 스케줄러에서만 단계를 이동합니다. 1은 변경하지 않습니다.",
        "Verschiebt Schritte nur bei eigenem Schrittplan. 1 lässt sie unverändert.",
        "Desloca os passos apenas no agendamento personalizado. 1 não altera os passos.",
        "Csak egyéni ütemezésnél tolja el a lépéseket. 1 esetén nincs eltolás.",
        "Zamik korakov velja le za razpored po meri. 1 pomeni brez zamika.",
    ]), json!(1), Control::Slider { min: 0.01, max: 20.0, step: 0.01 }));

    for (selector, prefix, plugins) in [(SOLVER, "s", catalogue.solvers), (SCHEDULER, "t", catalogue.schedulers)] {
        for (index, plugin) in plugins.into_iter().enumerate() {
            for param in plugin.params {
                ensure!(!param.label.trim().is_empty() && !param.hint.trim().is_empty(),
                    "Missing Flash plugin text for {}", param.key);
                let mut control = field(
                    format!("flash_{prefix}{index}_{}", param.key),
                    BTreeMap::from([("en".into(), param.label)]),
                    BTreeMap::from([("en".into(), param.hint)]),
                    param.default, param.control,
                );
                control.when.insert(selector.into(), json!(plugin.name));
                recipe.fields.push(control);
            }
        }
    }
    Ok(())
}

pub(super) fn parameter(body: &mut Value, field: &Field, parameters: &mut BTreeMap<String, Value>) -> anyhow::Result<()> {
    let value = &parameters[&field.key];
    match field.key.as_str() {
        SOLVER if value != NATIVE => body["infer_method"] = value.clone(),
        SCHEDULER if value != NATIVE => body["scheduler"] = value.clone(),
        SOLVER | SCHEDULER => {}
        SHIFT if body.get("scheduler").is_some() => body["flow_shift"] = value.clone(),
        SHIFT => {
            parameters.remove(SHIFT);
        }
        key => {
            let name = field.when.values().next().and_then(Value::as_str).context("Missing Flash plugin name")?;
            let param = key.splitn(3, '_').nth(2).context("Invalid Flash plugin key")?;
            body["plugin_params"][format!("{name}:{param}")] = value.clone();
        }
    }
    Ok(())
}
