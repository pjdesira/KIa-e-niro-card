/*
 * Cartão Kia e-Niro para Home Assistant
 * Integração: Kia Uvo / Hyundai Bluelink (domínio kia_uvo)
 * Sem dependências. Deteta as entidades sozinho pela chave de tradução.
 */
const VERSION = "1.0.0";
const ALL_SECTIONS = ["header", "car", "charge", "climate", "battery12", "info"];

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const DOORS = [
  ["front_left_door_is_open", "Porta frente esq."],
  ["front_right_door_is_open", "Porta frente dir."],
  ["back_left_door_is_open", "Porta trás esq."],
  ["back_right_door_is_open", "Porta trás dir."],
  ["hood_is_open", "Capô"],
  ["trunk_is_open", "Mala"],
];
const WINDOWS = [
  ["front_left_window_is_open", "Vidro frente esq."],
  ["front_right_window_is_open", "Vidro frente dir."],
  ["back_left_window_is_open", "Vidro trás esq."],
  ["back_right_window_is_open", "Vidro trás dir."],
  ["sunroof_is_open", "Teto de abrir"],
];
// Concordância em português: portas e mala são femininas
const gender = (label, base) => base + (/^(Porta|Mala)/.test(label) ? "a" : "o");
const WARNINGS = [
  ["battery_auxiliary_fail_warning_is_on", "Falha na bateria de 12 V"],
  ["auto_cut_battery_prewarning_on", "Pré-aviso de corte da bateria"],
  ["tire_pressure_all_warning_is_on", "Aviso de pressão dos pneus"],
  ["brake_fluid_warning_is_on", "Líquido dos travões"],
  ["washer_fluid_warning_is_on", "Líquido limpa-vidros"],
  ["smart_key_battery_warning_is_on", "Pilha da chave"],
  ["headlamp_left_low", "Médio esquerdo"],
  ["headlamp_right_low", "Médio direito"],
  ["headlamp_left_high", "Máximo esquerdo"],
  ["headlamp_right_high", "Máximo direito"],
  ["headlamp_left_bifunc", "Farol bi-função esq."],
  ["headlamp_right_bifunc", "Farol bi-função dir."],
  ["stop_lamp_left", "Luz de travão esq."],
  ["stop_lamp_right", "Luz de travão dir."],
  ["turn_signal_left_front", "Pisca frente esq."],
  ["turn_signal_right_front", "Pisca frente dir."],
  ["turn_signal_left_rear", "Pisca trás esq."],
  ["turn_signal_right_rear", "Pisca trás dir."],
  ["hazard_lights_on", "4 piscas ligados"],
];

class KiaENiroCard extends HTMLElement {
  static getStubConfig() { return {}; }

  static getConfigForm() {
    return {
      schema: [
        { name: "device_id", selector: { device: { integration: "kia_uvo" } } },
        { name: "title", selector: { text: {} } },
        { name: "sections", selector: { select: { multiple: true, mode: "list", options: [
          { value: "header", label: "Cabeçalho" },
          { value: "car", label: "Carro (portas e pneus)" },
          { value: "charge", label: "Bateria e carregamento" },
          { value: "climate", label: "Climatização" },
          { value: "battery12", label: "Bateria 12 V" },
          { value: "info", label: "Informações e atualização" },
        ] } } },
      ],
    };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._ui = { temp: 21, duration: 10, defrost: false, heating: false };
    this._busy = new Set();
    this._history = null;
    this._historyAt = 0;
    this.shadowRoot.addEventListener("click", (e) => this._onClick(e));
    this.shadowRoot.addEventListener("input", (e) => this._onInput(e));
    this.shadowRoot.addEventListener("change", (e) => this._onChange(e));
    this.shadowRoot.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches("[role=button]")) {
        e.preventDefault();
        this._onClick(e);
      }
    });
  }

  setConfig(config) {
    this._config = { ...config };
    this._sig = null;
    if (this._hass) this.hass = this._hass;
  }

  getCardSize() { return (this._config?.sections?.length || 6) * 3; }

  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    this._resolve();
    const sig = Object.values(this._map).map((id) => hass.states[id]?.last_updated || "-").join("|")
      + Object.keys(this._map).length;
    if (sig !== this._sig && !this._dragging) {
      this._sig = sig;
      this._render();
    }
    this._loadHistory();
  }

  connectedCallback() {
    // Atualiza os textos "há X min" mesmo sem mudanças de estado
    this._timer = setInterval(() => !this._dragging && this._render(), 60000);
  }

  disconnectedCallback() { clearInterval(this._timer); }

  /* ---------- entidades ---------- */

  _resolve() {
    const all = Object.values(this._hass.entities || {}).filter((e) => e.platform === "kia_uvo");
    const device = this._config.device_id || all.find((e) => e.device_id)?.device_id;
    this._device = device;
    const map = {};
    for (const e of all) {
      if (e.device_id !== device || !e.translation_key) continue;
      map[`${e.entity_id.split(".")[0]}.${e.translation_key}`] = e.entity_id;
    }
    Object.assign(map, this._config.entities || {});
    this._map = map;
  }

  _id(key) { return this._map[key]; }

  _st(key) {
    const s = this._hass.states[this._map[key]];
    return s && !["unknown", "unavailable"].includes(s.state) ? s : null;
  }

  _num(key) {
    const s = this._st(key);
    const n = s ? Number(s.state) : NaN;
    return Number.isFinite(n) ? n : null;
  }

  _on(key) {
    const s = this._st(key);
    return s ? s.state === "on" : null;
  }

  _bin(k) { return this._on(`binary_sensor.${k}`); }

  _val(key, decimals = 0) {
    const n = this._num(key);
    if (n === null) return null;
    const unit = this._st(key).attributes.unit_of_measurement || "";
    return `${n.toLocaleString("pt-PT", { maximumFractionDigits: decimals })} ${unit}`.trim();
  }

  _ago(key) {
    const s = this._st(key);
    if (!s) return null;
    const min = Math.round((Date.now() - new Date(s.state)) / 60000);
    if (!Number.isFinite(min)) return null;
    if (min < 2) return "agora mesmo";
    if (min < 60) return `há ${min} min`;
    if (min < 48 * 60) return `há ${Math.round(min / 60)} h`;
    return `há ${Math.round(min / 1440)} dias`;
  }

  _duration(key) {
    const m = this._num(key);
    if (!m || m <= 0) return null;
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
  }

  /* ---------- desenho ---------- */

  _render() {
    if (!this._hass || !this._config) return;
    const sections = this._config.sections?.length ? this._config.sections : ALL_SECTIONS;
    const focus = this.shadowRoot.activeElement?.dataset?.focus;
    let body;
    if (!this._device && !Object.keys(this._map).length) {
      body = `<div class="empty">Não encontrei entidades da integração <b>Kia Uvo / Hyundai Bluelink</b>.</div>`;
    } else {
      body = ALL_SECTIONS.filter((s) => sections.includes(s)).map((s) => this[`_s_${s}`]()).join("");
    }
    this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card>${body}
      <div class="toast" role="status">${esc(this._toast || "")}</div>${this._confirmHtml()}</ha-card>`;
    if (focus) this.shadowRoot.querySelector(`[data-focus="${focus}"]`)?.focus();
  }

  _s_header() {
    const dev = this._hass.devices?.[this._device];
    const name = this._config.title || dev?.name_by_user || dev?.name || "Kia e-Niro";
    const soc = this._num("sensor.ev_battery_percentage");
    const range = this._val("sensor.ev_driving_range") || this._val("sensor.total_driving_range");
    const ago = this._ago("sensor.last_updated_at");
    const s = this._st("sensor.last_updated_at");
    const stale = s && Date.now() - new Date(s.state) > 864e5;
    const warns = WARNINGS.filter(([k]) => this._bin(k)).map(([, label]) => label);
    const open = [...DOORS, ...WINDOWS].filter(([k]) => this._bin(k)).map(([, label]) => label);
    return `<section class="head">
      <div><h2>${esc(name)}</h2>
        <div class="sub ${stale ? "warn" : ""}">${ago ? `Dados do carro ${esc(ago)}` : "Sem hora de atualização"}</div></div>
      <div class="hero"><b>${soc === null ? "–" : soc}<small>%</small></b><span>${esc(range || "")}</span></div>
      ${warns.length || open.length ? `<div class="chips">
        ${open.map((w) => `<span class="chip warn">${esc(w)}: ${gender(w, "abert")}</span>`).join("")}
        ${warns.map((w) => `<span class="chip bad">${esc(w)}</span>`).join("")}
      </div>` : ""}
    </section>`;
  }

  _part(key, svg, label) {
    const open = this._bin(key);
    const cls = open === null ? "na" : open ? "open" : "shut";
    const state = open === null ? "sem dados" : open ? gender(label, "abert") : gender(label, "fechad");
    const id = this._id(`binary_sensor.${key}`);
    return `<g class="part ${cls}" ${id ? `data-more="${esc(id)}" data-focus="${key}" tabindex="0" role="button"` : ""}
      aria-label="${label}: ${state}"><title>${label}: ${state}</title>${svg}</g>`;
  }

  _tyre(pos, x, y, label) {
    const warnKey = `tire_pressure_${pos}_warning_is_on`;
    const warn = this._bin(warnKey);
    const pressure = this._val(`sensor.tire_pressure_${pos}`, 1);
    const text = warn ? "Baixa" : pressure ? "" : warn === false ? "OK" : "–";
    const cls = warn ? "bad" : warn === false || pressure ? "good" : "na";
    const id = this._id(`sensor.tire_pressure_${pos}`) && pressure
      ? this._id(`sensor.tire_pressure_${pos}`) : this._id(`binary_sensor.${warnKey}`);
    return `<button class="tyre ${cls}" style="left:${x};top:${y}" ${id ? `data-more="${esc(id)}"` : ""} data-focus="t${pos}">
      <span>${label}</span><b>${esc(pressure || text)}</b>${pressure && warn ? "<em>Baixa</em>" : ""}</button>`;
  }

  _s_car() {
    const lockState = this._st("lock.door_lock")?.state;
    const locked = lockState === "locked" ? true : lockState === "unlocked" ? false : null;
    const plugged = this._bin("ev_battery_is_plugged_in");
    const charging = this._bin("ev_battery_is_charging");
    const port = this._bin("ev_charge_port_door_is_open");
    const door = (key, x, y, side, label) => {
      // A porta roda em torno da dobradiça (à frente) quando está aberta
      const open = this._bin(key);
      const hinge = side === "l" ? x : x + 12;
      const rot = open ? (side === "l" ? 38 : -38) : 0;
      return this._part(key, `<rect x="${x}" y="${y}" width="12" height="62" rx="5" transform="rotate(${rot} ${hinge} ${y})"/>`, label);
    };
    const glass = (key, x, y, label) => this._bin(key) === null ? "" :
      this._part(key, `<rect class="glass" x="${x}" y="${y}" width="9" height="46" rx="4"/>`, label);
    const hasWindows = WINDOWS.some(([k]) => this._bin(k) !== null);
    const openCount = DOORS.filter(([k]) => this._bin(k)).length;
    const summary = openCount ? `${openCount} ${openCount > 1 ? "aberturas" : "abertura"}` : "Tudo fechado";
    return `<section>
      <h3>Portas e pneus <span class="${openCount ? "warn" : "good"}">${summary}</span></h3>
      <div class="car">
        <svg viewBox="0 0 320 400" aria-label="Vista de cima do carro">
          <g class="wheel">
            <rect x="77" y="78" width="22" height="58" rx="9"/><rect x="221" y="78" width="22" height="58" rx="9"/>
            <rect x="77" y="270" width="22" height="58" rx="9"/><rect x="221" y="270" width="22" height="58" rx="9"/>
          </g>
          <path class="body" d="M160 22 C205 22 228 38 232 76 L236 140 L236 318 C234 358 212 378 160 378 C108 378 86 358 84 318 L84 140 L88 76 C92 38 115 22 160 22Z"/>
          <path class="windscreen" d="M108 132 Q160 112 212 132 L202 166 Q160 156 118 166Z"/>
          <path class="windscreen" d="M118 292 Q160 300 202 292 L210 320 Q160 332 110 320Z"/>
          <rect class="roof" x="116" y="172" width="88" height="114" rx="14"/>
          ${this._part("hood_is_open", `<path d="M112 50 Q160 34 208 50 L214 112 Q160 96 106 112Z"/>`, "Capô")}
          ${this._part("trunk_is_open", `<path d="M108 330 Q160 342 212 330 L208 360 Q160 374 112 360Z"/>`, "Mala")}
          ${door("front_left_door_is_open", 80, 154, "l", "Porta frente esquerda")}
          ${door("front_right_door_is_open", 228, 154, "r", "Porta frente direita")}
          ${door("back_left_door_is_open", 80, 222, "l", "Porta trás esquerda")}
          ${door("back_right_door_is_open", 228, 222, "r", "Porta trás direita")}
          ${glass("front_left_window_is_open", 101, 172, "Vidro frente esquerdo")}
          ${glass("front_right_window_is_open", 210, 172, "Vidro frente direito")}
          ${glass("back_left_window_is_open", 101, 232, "Vidro trás esquerdo")}
          ${glass("back_right_window_is_open", 210, 232, "Vidro trás direito")}
          ${plugged ? `<path class="cable ${charging ? "flow" : ""}" d="M160 26 C160 4 200 12 232 6 L320 6"/>` : ""}
          <circle class="port ${charging ? "charging" : plugged ? "plugged" : port ? "open" : ""}" cx="160" cy="28" r="7">
            <title>Porta de carregamento</title></circle>
        </svg>
        ${this._tyre("front_left", "0%", "20%", "Frente esq.")}
        ${this._tyre("front_right", "78%", "20%", "Frente dir.")}
        ${this._tyre("rear_left", "0%", "70%", "Trás esq.")}
        ${this._tyre("rear_right", "78%", "70%", "Trás dir.")}
        ${locked === null ? "" : `<button class="lock ${locked ? "good" : "warn"}" data-act="${locked ? "unlock" : "lock"}" data-focus="lock"
          aria-label="${locked ? "Trancado. Destrancar" : "Destrancado. Trancar"}"><ha-icon icon="mdi:${locked ? "lock" : "lock-open-variant"}"></ha-icon></button>`}
      </div>
      <div class="row">
        ${this._id("lock.door_lock") ? this._btn("lock", "mdi:lock", "Trancar") + this._btn("unlock", "mdi:lock-open-variant", "Destrancar") : ""}
        ${hasWindows && this._id("button.close_all_windows") ? this._btn("winclose", "mdi:window-closed", "Fechar vidros") : ""}
        ${hasWindows && this._id("button.vent_all_windows") ? this._btn("winvent", "mdi:window-open-variant", "Ventilar") : ""}
      </div>
    </section>`;
  }

  _btn(act, icon, label, extra = "") {
    const busy = this._busy.has(act);
    return `<button class="btn ${extra}" data-act="${act}" data-focus="${act}" ${busy ? "disabled" : ""}>
      <ha-icon icon="${busy ? "mdi:loading" : icon}" class="${busy ? "spin" : ""}"></ha-icon><span>${label}</span></button>`;
  }

  _stat(key, label, value) {
    if (value === null || value === undefined) return "";
    const id = this._id(key);
    return `<button class="stat" ${id ? `data-more="${esc(id)}"` : ""} data-focus="${key}"><span>${label}</span><b>${esc(value)}</b></button>`;
  }

  _limit(kind, label) {
    const key = `number.ev_charge_limits_${kind}`;
    const v = this._num(key);
    if (v === null) return "";
    return `<label class="slider"><span>${label}</span>
      <input type="range" min="50" max="100" step="10" value="${v}" data-limit="${key}" data-focus="${key}">
      <output>${v}%</output></label>`;
  }

  _s_charge() {
    const soc = this._num("sensor.ev_battery_percentage");
    const charging = this._bin("ev_battery_is_charging");
    const plugged = this._bin("ev_battery_is_plugged_in");
    const port = this._bin("ev_charge_port_door_is_open");
    const ac = this._num("number.ev_charge_limits_ac");
    const status = charging ? "A carregar" : plugged ? "Ligado, parado" : plugged === false ? "Desligado" : "Sem dados";
    const remaining = charging ? this._duration("sensor.ev_estimated_current_charge_duration") : null;
    const power = this._num("sensor.ev_charging_power");
    return `<section>
      <h3>Bateria e carregamento <span class="${charging ? "good" : ""}">${status}</span></h3>
      <button class="bar" ${this._id("sensor.ev_battery_percentage") ? `data-more="${esc(this._id("sensor.ev_battery_percentage"))}"` : ""}
        aria-label="Bateria ${soc ?? "sem dados"}%">
        <i class="${charging ? "flow" : ""} ${soc !== null && soc <= 15 ? "bad" : soc !== null && soc <= 30 ? "warn" : ""}" style="width:${soc ?? 0}%"></i>
        ${ac !== null ? `<u style="left:${ac}%" title="Limite AC ${ac}%"></u>` : ""}
        <b>${soc === null ? "–" : `${soc}%`}</b>
      </button>
      ${remaining ? `<div class="note">Faltam cerca de <b>${esc(remaining)}</b>${power > 0 ? ` · ${esc(this._val("sensor.ev_charging_power", 1))}` : ""}</div>` : ""}
      <div class="stats">
        ${this._stat("sensor.ev_driving_range", "Autonomia", this._val("sensor.ev_driving_range"))}
        ${this._stat("sensor.ev_battery_soh_percentage", "Saúde (SoH)", this._val("sensor.ev_battery_soh_percentage", 1))}
        ${charging ? "" : this._stat("sensor.ev_estimated_fast_charge_duration", "Carga rápida DC", this._duration("sensor.ev_estimated_fast_charge_duration"))}
        ${charging ? "" : this._stat("sensor.ev_estimated_station_charge_duration", "Posto / wallbox", this._duration("sensor.ev_estimated_station_charge_duration"))}
        ${charging ? "" : this._stat("sensor.ev_estimated_portable_charge_duration", "Tomada", this._duration("sensor.ev_estimated_portable_charge_duration"))}
        ${this._stat("sensor.power_consumption_30d", "Consumo 30 dias", this._val("sensor.power_consumption_30d", 0))}
      </div>
      ${this._limit("ac", "Limite AC")}${this._limit("dc", "Limite DC")}
      <div class="row">
        ${this._id("switch.ev_charging") ? (charging
          ? this._btn("chargestop", "mdi:stop", "Parar carga", "on")
          : this._btn("chargestart", "mdi:ev-station", "Iniciar carga")) : ""}
        ${this._id("switch.ev_charge_port_door") ? (port
          ? this._btn("portclose", "mdi:ev-plug-ccs2", "Fechar tampa")
          : this._btn("portopen", "mdi:ev-plug-ccs2", "Abrir tampa")) : ""}
      </div>
    </section>`;
  }

  _s_climate() {
    const on = this._bin("air_control_is_on") ?? (this._st("switch.climate")?.state === "on");
    const u = this._ui;
    const heated = [
      ["defrost_is_on", "Desembaciador"], ["back_window_heater_is_on", "Vidro traseiro"],
      ["steering_wheel_heater_is_on", "Volante"], ["side_mirror_heater_is_on", "Espelhos"],
      ["front_left_seat_heater_on", "Banco esq."], ["front_right_seat_heater_on", "Banco dir."],
    ].filter(([k]) => this._bin(k)).map(([, l]) => `<span class="chip on">${l}</span>`).join("");
    const outside = this._val("sensor.outside_temperature", 1);
    return `<section>
      <h3>Climatização <span class="${on ? "good" : ""}">${on ? "Ligada" : "Desligada"}${outside ? ` · exterior ${esc(outside)}` : ""}</span></h3>
      ${heated ? `<div class="chips">${heated}</div>` : ""}
      <label class="slider"><span>Temperatura</span>
        <input type="range" min="16" max="30" step="0.5" value="${u.temp}" data-ui="temp" data-focus="temp">
        <output>${String(u.temp).replace(".", ",")} °C</output></label>
      <label class="slider"><span>Duração</span>
        <input type="range" min="5" max="30" step="5" value="${u.duration}" data-ui="duration" data-focus="duration">
        <output>${u.duration} min</output></label>
      <div class="checks">
        <label><input type="checkbox" data-ui="defrost" data-focus="defrost" ${u.defrost ? "checked" : ""}> Desembaciar para-brisas</label>
        <label><input type="checkbox" data-ui="heating" data-focus="heating" ${u.heating ? "checked" : ""}> Aquecer vidro traseiro e volante</label>
      </div>
      <div class="row">${this._btn("climstart", "mdi:fan", on ? "Reenviar" : "Ligar", on ? "on" : "")}${this._btn("climstop", "mdi:fan-off", "Desligar")}</div>
    </section>`;
  }

  _spark() {
    const pts = this._history;
    if (!pts || pts.length < 2) return "";
    const t0 = pts[0][0], t1 = Math.max(Date.now(), t0 + 1);
    const x = (t) => ((t - t0) / (t1 - t0)) * 300;
    const min = Math.min(...pts.map((p) => p[1]));
    const limit = this._config.warn_12v ?? 70;
    // Escala ajustada aos dados, para as quedas ficarem visíveis
    const lo = Math.max(0, Math.min(min, limit) - 5);
    const hi = Math.min(100, Math.max(limit, ...pts.map((p) => p[1])) + 5);
    const y = (v) => 56 - ((v - lo) / (hi - lo || 1)) * 52;
    let d = `M0 ${y(pts[0][1])}`;
    for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i][0]).toFixed(1)} V${y(pts[i][1]).toFixed(1)}`;
    d += " H300";
    return `<svg class="spark" viewBox="0 0 300 60" preserveAspectRatio="none" aria-label="12 V nos últimos 7 dias">
      <line x1="0" x2="300" y1="${y(limit)}" y2="${y(limit)}"/><path d="${d}"/></svg>
      <div class="note">Últimos 7 dias · mínimo <b>${min}%</b></div>`;
  }

  _s_battery12() {
    const v = this._num("sensor.car_battery_percentage");
    const warnAt = this._config.warn_12v ?? 70;
    const badAt = this._config.critical_12v ?? 55;
    const fail = this._bin("battery_auxiliary_fail_warning_is_on");
    const cls = v === null ? "na" : fail || v < badAt ? "bad" : v < warnAt ? "warn" : "good";
    const label = { na: "Sem dados", bad: "Crítica", warn: "Baixa", good: "Boa" }[cls];
    const id = this._id("sensor.car_battery_percentage");
    return `<section>
      <h3>Bateria de 12 V <span class="${cls}">${label}</span></h3>
      <button class="gauge ${cls}" ${id ? `data-more="${esc(id)}"` : ""} data-focus="g12">
        <ha-icon icon="mdi:car-battery"></ha-icon><b>${v === null ? "–" : `${v}%`}</b>
        <span class="track"><i style="width:${v ?? 0}%"></i></span></button>
      ${cls === "bad" || cls === "warn" ? `<div class="note warn">Evita atualizações forçadas. Põe o carro em modo "ready" por algum tempo para recarregar a 12 V.</div>` : ""}
      ${this._spark()}
    </section>`;
  }

  _s_info() {
    return `<section>
      <h3>Informações</h3>
      <div class="stats">
        ${this._stat("sensor.odometer", "Odómetro", this._val("sensor.odometer"))}
        ${this._stat("sensor.next_service_distance", "Próxima revisão", this._val("sensor.next_service_distance"))}
        ${this._stat("sensor.geocode_name", "Localização", this._st("sensor.geocode_name")?.state ?? null)}
        ${this._stat("device_tracker.location", "Mapa", this._st("device_tracker.location") ? "Ver" : null)}
        ${this._stat("sensor.dtc_count", "Avarias (DTC)", this._val("sensor.dtc_count"))}
      </div>
      <div class="row">
        ${this._btn("update", "mdi:cloud-refresh", "Ler da nuvem")}
        ${this._id("button.force_refresh") ? this._btn("force", "mdi:car-connected", "Acordar o carro") : ""}
      </div>
    </section>`;
  }

  _confirmHtml() {
    const c = this._confirm;
    if (!c) return "";
    return `<div class="overlay"><div class="dialog" role="alertdialog" aria-label="Confirmar">
      <p>${esc(c.text)}</p><div class="row">
      <button class="btn" data-confirm="no" data-focus="no"><span>Cancelar</span></button>
      <button class="btn on" data-confirm="yes" data-focus="yes"><span>Confirmar</span></button></div></div></div>`;
  }

  /* ---------- interação ---------- */

  _actions(act) {
    const dev = { device_id: this._device };
    const press = (k) => ["button", "press", { entity_id: this._id(`button.${k}`) }];
    const sw = (k, on) => ["switch", on ? "turn_on" : "turn_off", { entity_id: this._id(`switch.${k}`) }];
    const u = this._ui;
    return {
      lock: { call: ["lock", "lock", { entity_id: this._id("lock.door_lock") }] },
      unlock: { call: ["lock", "unlock", { entity_id: this._id("lock.door_lock") }], ask: "Destrancar o carro?" },
      winclose: { call: press("close_all_windows") },
      winvent: { call: press("vent_all_windows"), ask: "Abrir ligeiramente todos os vidros?" },
      chargestart: { call: sw("ev_charging", true) },
      chargestop: { call: sw("ev_charging", false), ask: "Parar o carregamento?" },
      portopen: { call: sw("ev_charge_port_door", true), ask: "Abrir a tampa de carregamento?" },
      portclose: { call: sw("ev_charge_port_door", false) },
      climstart: { call: ["kia_uvo", "start_climate", { ...dev, climate: true, temperature: u.temp,
        duration: u.duration, defrost: u.defrost, heating: u.heating ? "1" : "0" }] },
      climstop: { call: ["kia_uvo", "stop_climate", dev] },
      update: { call: ["kia_uvo", "update", dev] },
      force: { call: press("force_refresh"),
        ask: "Acordar o carro gasta bateria de 12 V e conta para o limite diário da Kia. Continuar?" },
    }[act];
  }

  _onClick(e) {
    const t = e.composedPath().find((n) => n.dataset && (n.dataset.act || n.dataset.more || n.dataset.confirm));
    if (!t) return;
    if (t.dataset.confirm) {
      const c = this._confirm;
      this._confirm = null;
      if (t.dataset.confirm === "yes") this._run(c.act, c.call);
      else this._render();
    } else if (t.dataset.act) {
      const a = this._actions(t.dataset.act);
      if (!a || this._busy.has(t.dataset.act)) return;
      if (a.ask) {
        this._confirm = { act: t.dataset.act, call: a.call, text: a.ask };
        this._render();
        this.shadowRoot.querySelector('[data-confirm="no"]').focus();
      } else this._run(t.dataset.act, a.call);
    } else {
      this.dispatchEvent(new CustomEvent("hass-more-info", {
        detail: { entityId: t.dataset.more }, bubbles: true, composed: true }));
    }
  }

  async _run(act, [domain, service, data]) {
    this._busy.add(act);
    this._say("A enviar o comando. Pode demorar até alguns minutos.");
    try {
      await this._hass.callService(domain, service, data);
      this._say("Comando enviado. Confirma o estado dentro de momentos.");
    } catch (err) {
      this._say(`Falhou: ${err?.message || err}`);
    } finally {
      this._busy.delete(act);
      this._render();
    }
  }

  _say(text) {
    this._toast = text;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { this._toast = ""; this._render(); }, 8000);
    this._render();
  }

  _onInput(e) {
    const el = e.target;
    if (el.type !== "range") return;
    this._dragging = true;
    const v = Number(el.value);
    const out = el.parentElement.querySelector("output");
    if (el.dataset.limit) out.textContent = `${v}%`;
    else {
      this._ui[el.dataset.ui] = v;
      out.textContent = el.dataset.ui === "temp" ? `${String(v).replace(".", ",")} °C` : `${v} min`;
    }
  }

  _onChange(e) {
    const el = e.target;
    this._dragging = false;
    if (el.type === "checkbox") this._ui[el.dataset.ui] = el.checked;
    if (el.dataset.limit) {
      this._run(el.dataset.limit, ["number", "set_value",
        { entity_id: this._id(el.dataset.limit), value: Number(el.value) }]);
    }
  }

  async _loadHistory() {
    const id = this._id("sensor.car_battery_percentage");
    const wanted = !this._config.sections?.length || this._config.sections.includes("battery12");
    if (!id || !wanted || Date.now() - this._historyAt < 600000) return;
    this._historyAt = Date.now();
    try {
      const res = await this._hass.callWS({
        type: "history/history_during_period",
        start_time: new Date(Date.now() - 7 * 864e5).toISOString(),
        entity_ids: [id], minimal_response: true, no_attributes: true,
      });
      this._history = (res[id] || [])
        .map((p) => [(p.lu ?? p.lc) * 1000, Number(p.s)])
        .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] >= 0);
      this._render();
    } catch (_) { /* sem histórico: o gráfico fica escondido */ }
  }
}

const STYLE = `
:host{--g:var(--success-color,#43a047);--w:var(--warning-color,#ef8f00);--b:var(--error-color,#db4437);
  --p:var(--primary-color,#03a9f4);--soft:var(--secondary-background-color,#f1f3f5);
  --line:var(--divider-color,#ddd);--muted:var(--secondary-text-color,#6b7280);display:block}
ha-card{display:block;position:relative;overflow:hidden;color:var(--primary-text-color,#111)}
section{padding:16px;border-top:1px solid var(--line)}section:first-of-type{border-top:0}
button{font:inherit;color:inherit;border:0;background:none;padding:0;cursor:pointer}
button:focus-visible,[role=button]:focus-visible,input:focus-visible{outline:2px solid var(--p);outline-offset:2px}
h2{margin:0;font-size:1.35rem}h3{margin:0 0 12px;font-size:1rem;display:flex;justify-content:space-between;gap:8px}
h3 span{font-weight:400;font-size:.85rem;color:var(--muted);text-align:right}
.head{display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center}
.head .chips{grid-column:1/-1}.sub,.note{font-size:.85rem;color:var(--muted)}.note{margin:8px 0}
.hero{text-align:right}.hero b{font-size:2.2rem;line-height:1}.hero small{font-size:1rem}.hero span{display:block;color:var(--muted)}
.good,h3 span.good{color:var(--g)}.warn,h3 span.warn,.sub.warn,.note.warn{color:var(--w)}.bad,h3 span.bad{color:var(--b)}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{font-size:.8rem;padding:3px 10px;border-radius:99px;border:1px solid currentColor}
.chip.on{color:var(--p)}
.car{position:relative;max-width:380px;margin:0 auto}.car svg{display:block;width:100%;overflow:visible}
.wheel rect{fill:var(--muted)}.body{fill:var(--soft);stroke:var(--muted);stroke-width:2}
.windscreen{fill:var(--p);opacity:.25}.roof{fill:none;stroke:var(--line);stroke-width:2}
.part{cursor:pointer}.part>rect,.part>path{fill:var(--card-background-color,#fff);stroke:var(--muted);stroke-width:1.5;transition:.3s}
.part.open>rect,.part.open>path{fill:var(--b);stroke:var(--b);opacity:.9}
.part.na>rect,.part.na>path{stroke-dasharray:4 4}
.part.shut>.glass{fill:var(--p);fill-opacity:.35}.part.open>.glass{fill:var(--w);stroke:var(--w)}
.port{fill:var(--muted)}.port.open{fill:var(--w)}.port.plugged{fill:var(--p)}.port.charging{fill:var(--g);animation:pulse 1.4s infinite}
.cable{fill:none;stroke:var(--p);stroke-width:4;stroke-linecap:round}.cable.flow{stroke:var(--g);stroke-dasharray:10 8;animation:flow 1s linear infinite}
.tyre{position:absolute;width:22%;min-height:52px;padding:6px 2px;border-radius:12px;background:var(--soft);border:2px solid var(--line);
  transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;justify-content:center}
.tyre span{font-size:.68rem;color:var(--muted)}.tyre b{font-size:.95rem}.tyre em{font-size:.7rem;font-style:normal}
.tyre.good{border-color:var(--g)}.tyre.bad{border-color:var(--b);animation:pulse 1.4s infinite}
.lock{position:absolute;left:50%;top:57%;transform:translate(-50%,-50%);width:52px;height:52px;border-radius:50%;
  background:var(--card-background-color,#fff);border:2px solid currentColor}
.row{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.btn{flex:1 1 90px;min-height:52px;border-radius:12px;background:var(--soft);display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:2px;padding:6px;font-size:.82rem}
.btn:hover{filter:brightness(.95)}.btn.on{background:var(--p);color:var(--text-primary-color,#fff)}.btn:disabled{opacity:.6;cursor:wait}
.bar{display:block;position:relative;width:100%;height:36px;border-radius:12px;background:var(--soft);overflow:hidden}
.bar i{position:absolute;inset:0 auto 0 0;background:var(--g);opacity:.75}.bar i.warn{background:var(--w)}.bar i.bad{background:var(--b)}
.bar i.flow{background-image:repeating-linear-gradient(115deg,transparent 0 12px,rgba(255,255,255,.35) 12px 24px);background-size:53px 100%;animation:stripes 1s linear infinite}
.bar u{position:absolute;top:0;bottom:0;width:2px;background:var(--primary-text-color,#111);opacity:.5;transform:translateX(-2px)}
.bar b{position:relative;line-height:36px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-top:10px}
.stat{background:var(--soft);border-radius:10px;padding:8px 10px;text-align:left}
.stat span{display:block;font-size:.75rem;color:var(--muted)}.stat b{font-size:.95rem}
.slider{display:grid;grid-template-columns:90px 1fr 62px;gap:8px;align-items:center;margin-top:10px;font-size:.9rem}
.slider input{width:100%;accent-color:var(--p)}.slider output{text-align:right;font-weight:600}
.checks{display:flex;flex-wrap:wrap;gap:6px 16px;margin-top:10px;font-size:.88rem}
.gauge{display:grid;grid-template-columns:auto auto 1fr;gap:12px;align-items:center;width:100%}
.gauge ha-icon{--mdc-icon-size:32px}.gauge b{font-size:1.6rem}
.track{height:12px;border-radius:99px;background:var(--soft);overflow:hidden}.track i{display:block;height:100%;background:currentColor}
.spark{display:block;width:100%;height:60px;margin-top:12px}.spark path{fill:none;stroke:var(--p);stroke-width:2;vector-effect:non-scaling-stroke}
.spark line{stroke:var(--w);stroke-dasharray:4 4;vector-effect:non-scaling-stroke}
.toast{position:sticky;bottom:8px;margin:0 12px;padding:10px 14px;border-radius:10px;background:var(--primary-text-color,#111);
  color:var(--card-background-color,#fff);font-size:.85rem;margin-bottom:8px}.toast:empty{display:none}
.overlay{position:absolute;inset:0;background:rgba(0,0,0,.45);z-index:2;display:flex;justify-content:center;align-items:flex-start}
.dialog{position:sticky;top:30vh;margin:80px 16px;padding:16px;border-radius:14px;max-width:320px;background:var(--card-background-color,#fff)}
.dialog p{margin:0}.empty{padding:16px}
.spin{animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes pulse{50%{opacity:.65}}
@keyframes flow{to{stroke-dashoffset:18}}
@keyframes stripes{to{background-position:53px 0}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
`;

if (!customElements.get("kia-eniro-card")) {
  customElements.define("kia-eniro-card", KiaENiroCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "kia-eniro-card",
    name: "Kia e-Niro",
    description: "Estado e comandos do carro (Kia Uvo / Hyundai Bluelink)",
    preview: true,
  });
  console.info(`kia-eniro-card ${VERSION}`);
}
