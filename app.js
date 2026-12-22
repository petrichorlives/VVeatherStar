(() => {
  'use strict';

  /* ============================================================
     CONFIG + CONSTANTS
     ============================================================ */
  const WS_CONFIG = {
    apiKey: '5c2023567ce4ee49c2d715cc37bd75f0',
    lat: 39.7817,
    lon: -89.6501,
    units: 'imperial',
    refreshMs: 600000,
    toggleStageMs: 300000
  };

  const TZ = 'America/Chicago';
  const SAMPLE_CITY = 'Springfield';
  const SAMPLE_COORDS = { lat: 39.7817, lon: -89.6501 };
  const DESIGN_W = 1280;
  const DESIGN_H = 720;
  const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  const $ = (id) => document.getElementById(id);

  /* ============================================================
     STATE
     ============================================================ */
  let weatherStore = null;
  let airStore = null;
  let forecastDays = [];
  let demoMode = false;
  let currentStageMode = 'radar';
  let radarModel = null;
  let lastStageSwitch = Date.now();
  let introDismissed = false;
  let stageReady = false;
  let availableVoices = [];
  let isRecapActive = false;
  let recapSession = 0;
  let recapTimers = new Set();
  let lastTickerTs = 0;
  let tickerPos = 0;
  let tickerWidth = 0;
  let currentTickerText = '';

  const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ============================================================
     SMALL HELPERS
     ============================================================ */
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  function getMain(cur) {
    return (cur && cur.weather && cur.weather[0] && cur.weather[0].main) || 'Clouds';
  }

  function getDescription(cur) {
    return (cur && cur.weather && cur.weather[0] && cur.weather[0].description) || '';
  }

  function getTZParts(date, options) {
    const parts = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: TZ }, options)).formatToParts(date);
    const out = {};
    parts.forEach((p) => { out[p.type] = p.value; });
    return out;
  }

  function cityDateKey(unixSec) {
    const p = getTZParts(new Date(unixSec * 1000), { year: 'numeric', month: '2-digit', day: '2-digit' });
    return `${p.year}-${p.month}-${p.day}`;
  }

  function cityHour24(unixSec) {
    const p = getTZParts(new Date(unixSec * 1000), { hour: 'numeric', hour12: false });
    return parseInt(p.hour, 10) % 24;
  }

  function timeLabel(unixSec) {
    if (!unixSec) return '--:--';
    const p = getTZParts(new Date(unixSec * 1000), { hour: 'numeric', minute: '2-digit', hour12: true });
    return `${p.hour}:${p.minute} ${p.dayPeriod}`;
  }

  function shortTimeLabel(unixSec) {
    if (!unixSec) return '--';
    const p = getTZParts(new Date(unixSec * 1000), { hour: 'numeric', hour12: true });
    return `${p.hour} ${p.dayPeriod}`;
  }

  function weekdayLabel(unixSec) {
    const d = new Date(unixSec * 1000);
    // Use the local date at the city, then read the weekday in UTC to avoid host-timezone drift.
    const p = getTZParts(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
    return WEEKDAYS[new Date(Date.UTC(+p.year, +p.month - 1, +p.day)).getUTCDay()];
  }

  function monthDayLabel(unixSec) {
    const p = getTZParts(new Date(unixSec * 1000), { month: 'short', day: 'numeric' });
    return `${p.month.toUpperCase()} ${p.day}`;
  }

  function durationLabel(minutes) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    return `${h}H ${String(m).padStart(2, '0')}M`;
  }

  function dewPointF(tempF, rh) {
    const tC = (tempF - 32) * 5 / 9;
    const a = 17.625;
    const b = 243.04;
    const gamma = Math.log(Math.max(1, rh) / 100) + (a * tC) / (b + tC);
    const td = (b * gamma) / (a - gamma);
    return Math.round(td * 9 / 5 + 32);
  }

  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  function compassFromDeg(deg) {
    const d = ((Number(deg) || 0) % 360 + 360) % 360;
    return COMPASS[Math.round(d / 22.5) % 16];
  }

  function conditionLabel(main, description) {
    const m = (main || '').toLowerCase();
    const d = (description || '').toLowerCase();
    if (m.includes('thunder') || d.includes('thunder')) return 'THUNDERSTORMS';
    if (m.includes('snow') || m.includes('sleet') || d.includes('sleet')) return d.includes('light') ? 'LIGHT SNOW' : 'SNOW';
    if (m.includes('rain') || d.includes('shower')) return d.includes('light') ? 'LIGHT RAIN' : 'RAIN';
    if (m.includes('drizzle')) return 'DRIZZLE';
    if (m.includes('cloud')) {
      if (d.includes('overcast')) return 'OVERCAST';
      if (d.includes('broken')) return 'MOSTLY CLOUDY';
      if (d.includes('few')) return 'MOSTLY CLEAR';
      return 'PARTLY CLOUDY';
    }
    if (m.includes('clear')) return 'CLEAR';
    if (m.includes('mist') || m.includes('fog')) return 'FOG';
    if (m.includes('haze')) return 'HAZE';
    if (m.includes('smoke')) return 'SMOKE';
    return (description || main || '--').toUpperCase();
  }

  function summaryLine(cur, aqiLevel) {
    const main = getMain(cur).toLowerCase();
    const temp = cur.main.temp;
    const wind = (cur.wind && cur.wind.speed) || 0;
    if (main.includes('thunder')) return 'STORMS POSSIBLE. STAY WEATHER-AWARE.';
    if (main.includes('snow') || main.includes('sleet')) return 'SNOW LIKELY. ROADS MAY BE SLICK.';
    if (main.includes('rain') || main.includes('drizzle')) return 'KEEP AN UMBRELLA CLOSE TODAY.';
    if (aqiLevel && aqiLevel >= 4) return 'AIR QUALITY IS LOW. LIMIT TIME OUTSIDE.';
    if (temp <= 32) return 'BUNDLE UP. TEMPERATURES BELOW FREEZING.';
    if (wind >= 22) return 'BREEZY AT TIMES. HOLD ON TO YOUR HAT.';
    if (temp >= 90) return 'STAY COOL AND HYDRATED TODAY.';
    if (main.includes('clear') && temp >= 58) return 'A FINE DAY IN THE VALLEY.';
    return 'QUIET CONDITIONS ACROSS THE VALLEY.';
  }

  function formatPressureTrend(diff) {
    if (diff >= 0.8) return { arrow: '↗', cls: 'up' };
    if (diff <= -0.8) return { arrow: '↘', cls: 'down' };
    return { arrow: '→', cls: '' };
  }

  /* ============================================================
     WEATHER ICONS (inline SVG, no external images)
     ============================================================ */
  const CLOUD_PATH = 'M17 46h30c6.9 0 12-4.8 12-10.8S53.9 24.4 47 24.4h-2.2C42.6 16.7 36 12 28.5 12 19.8 12 13.2 18 11.4 25.6 6.2 26.7 2.5 31.2 2.5 36.3 2.5 41.9 9 46 16 46z';

  function svgSun(x, y, r) {
    let rays = '';
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const x1 = (x + Math.cos(a) * (r + 4)).toFixed(2);
      const y1 = (y + Math.sin(a) * (r + 4)).toFixed(2);
      const x2 = (x + Math.cos(a) * (r + 8.5)).toFixed(2);
      const y2 = (y + Math.sin(a) * (r + 8.5)).toFixed(2);
      rays += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
    }
    return `<g><g stroke="#ffd23f" stroke-width="3.2" stroke-linecap="round">${rays}</g><circle cx="${x}" cy="${y}" r="${r}" fill="#ffd23f" stroke="#fff3b0" stroke-width="1.6"/><circle cx="${(x - r * 0.28).toFixed(2)}" cy="${(y - r * 0.28).toFixed(2)}" r="${(r * 0.42).toFixed(2)}" fill="#ffe98a" opacity="0.9"/></g>`;
  }

  function svgMoon(x, y, s) {
    return `<g transform="translate(${x} ${y}) scale(${s})"><path d="M7-15A15 15 0 1 0 18 7 12 12 0 0 1 7-15Z" fill="#e6efff"/><circle cx="9" cy="-8" r="1.3" fill="#ffffff"/><circle cx="-9" cy="11" r="1" fill="#bcd4ff"/><circle cx="27" cy="-18" r="1.4" fill="#e6efff"/><circle cx="33" cy="-7" r="1" fill="#e6efff"/></g>`;
  }

  function svgStars() {
    return `<g fill="#e6efff"><circle cx="12" cy="11" r="1.5"/><circle cx="52" cy="15" r="1.1"/><circle cx="47" cy="7" r="1"/><circle cx="8" cy="24" r="1"/></g>`;
  }

  function svgCloud(body, shade, highlight, transform) {
    const t = transform ? ` transform="${transform}"` : '';
    return `<g${t}><path d="${CLOUD_PATH}" fill="${shade}" transform="translate(0 3)"/><path d="${CLOUD_PATH}" fill="${body}"/><path d="M18.5 21.5c3.5-4.6 8.3-6.9 13.2-7.2" fill="none" stroke="${highlight}" stroke-width="2.2" stroke-linecap="round" opacity="0.75"/></g>`;
  }

  function svgSnowflake(x, y) {
    return `<g stroke="#eaf6ff" stroke-width="2" stroke-linecap="round" transform="translate(${x} ${y})"><line x1="-4" y1="0" x2="4" y2="0"/><line x1="0" y1="-4" x2="0" y2="4"/><line x1="-2.7" y1="-2.7" x2="2.7" y2="2.7"/><line x1="-2.7" y1="2.7" x2="2.7" y2="-2.7"/></g>`;
  }

  function iconKind(main, description, isNight) {
    const m = (main || '').toLowerCase();
    const d = (description || '').toLowerCase();
    if (m.includes('thunder') || d.includes('thunder')) return 'storm';
    if (m.includes('snow') || m.includes('sleet') || d.includes('sleet')) return 'snow';
    if (m.includes('rain') || d.includes('shower')) return 'rain';
    if (m.includes('drizzle')) return 'drizzle';
    if (m.includes('fog') || m.includes('mist') || m.includes('haze') || m.includes('smoke')) return 'fog';
    if (m.includes('clear')) return isNight ? 'moon' : 'sun';
    if (m.includes('cloud')) {
      if (d.includes('few') || d.includes('scattered')) return isNight ? 'partlyNight' : 'partly';
      return 'clouds';
    }
    return isNight ? 'partlyNight' : 'partly';
  }

  function weatherIcon(main, description, isNight) {
    const kind = iconKind(main, description, isNight);
    let inner = '';
    if (kind === 'sun') {
      inner = svgSun(32, 32, 13);
    } else if (kind === 'moon') {
      inner = `<g transform="translate(-4 0)">${svgMoon(35, 29, 1.45)}</g>`;
    } else if (kind === 'partly') {
      inner = svgSun(21, 21, 9.5) + svgCloud('#edf3fd', '#8fa9d8', '#ffffff', 'translate(9 9) scale(0.84)');
    } else if (kind === 'partlyNight') {
      inner = svgMoon(23, 21, 0.9) + svgCloud('#dfe8fa', '#7e98c9', '#ffffff', 'translate(9 10) scale(0.84)');
    } else if (kind === 'clouds') {
      inner = svgCloud('#c4d4ee', '#7c97c6', '#e8f0fc', 'translate(-1 -1) scale(0.86)') + svgCloud('#eef4fd', '#93add9', '#ffffff', 'translate(9 11) scale(0.86)');
    } else if (kind === 'rain') {
      inner = svgCloud('#d3e0f4', '#8099c7', '#f4f8ff') +
        `<g stroke="#5ac8ff" stroke-width="3.2" stroke-linecap="round"><line x1="21" y1="49" x2="17" y2="58"/><line x1="33" y1="49" x2="29" y2="58"/><line x1="45" y1="49" x2="41" y2="58"/></g>`;
    } else if (kind === 'drizzle') {
      inner = svgCloud('#d3e0f4', '#8099c7', '#f4f8ff') +
        `<g fill="#7bd6ff"><circle cx="21" cy="52" r="2.2"/><circle cx="31" cy="56" r="2.2"/><circle cx="42" cy="51" r="2.2"/></g>`;
    } else if (kind === 'snow') {
      inner = svgCloud('#dfe9f8', '#8fa7d1', '#ffffff') + svgSnowflake(21, 55) + svgSnowflake(33, 59) + svgSnowflake(45, 55);
    } else if (kind === 'storm') {
      inner = svgCloud('#93a6c8', '#5f76a3', '#c7d6ee') +
        `<path d="M35 42 L26 55 H33.5 L28 64 L42 50 H34.5 L40 42 Z" fill="#ffd23f" stroke="#fff0a0" stroke-width="1"/>` +
        `<g stroke="#5ac8ff" stroke-width="3" stroke-linecap="round"><line x1="17" y1="51" x2="14" y2="58"/><line x1="48" y1="51" x2="45" y2="58"/></g>`;
    } else if (kind === 'fog') {
      inner = svgCloud('#d3e0f4', '#8099c7', '#f4f8ff') +
        `<g stroke="#c3d6f2" stroke-width="3.4" stroke-linecap="round"><line x1="9" y1="51" x2="27" y2="51"/><line x1="33" y1="51" x2="55" y2="51"/><line x1="15" y1="58" x2="40" y2="58"/><line x1="46" y1="58" x2="57" y2="58"/></g>`;
    } else {
      inner = svgSun(32, 32, 13);
    }
    return `<svg viewBox="0 0 64 64" role="presentation" aria-hidden="true">${inner}</svg>`;
  }

  /* ============================================================
     SAMPLE DATA (used only when the live API cannot be reached)
     ============================================================ */
  function buildSampleData() {
    const nowSec = Math.floor(Date.now() / 1000);
    const p = getTZParts(new Date(nowSec * 1000), { year: 'numeric', month: '2-digit', day: '2-digit' });
    const sunrise = Date.UTC(+p.year, +p.month - 1, +p.day, 13, 15) / 1000;
    const sunset = Date.UTC(+p.year, +p.month - 1, +p.day, 22, 35) / 1000;

    const temps = [31, 30, 29, 28, 27, 26, 25, 25, 25, 27, 30, 32, 33, 31, 29, 28, 26, 26, 28, 31, 34, 36, 35, 33, 31, 29];
    const profiles = [
      { main: 'Snow', desc: 'light snow', pop: 0.66 },
      { main: 'Snow', desc: 'light snow', pop: 0.58 },
      { main: 'Snow', desc: 'light snow', pop: 0.48 },
      { main: 'Snow', desc: 'light snow', pop: 0.38 },
      { main: 'Clouds', desc: 'overcast clouds', pop: 0.30 },
      { main: 'Clouds', desc: 'overcast clouds', pop: 0.22 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.18 },
      { main: 'Clouds', desc: 'overcast clouds', pop: 0.16 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.14 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.12 },
      { main: 'Clouds', desc: 'scattered clouds', pop: 0.10 },
      { main: 'Clouds', desc: 'scattered clouds', pop: 0.10 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.12 },
      { main: 'Clouds', desc: 'overcast clouds', pop: 0.15 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.14 },
      { main: 'Clouds', desc: 'scattered clouds', pop: 0.12 },
      { main: 'Clouds', desc: 'scattered clouds', pop: 0.10 },
      { main: 'Clear', desc: 'clear sky', pop: 0.05 },
      { main: 'Clear', desc: 'clear sky', pop: 0.05 },
      { main: 'Clouds', desc: 'few clouds', pop: 0.08 },
      { main: 'Clouds', desc: 'scattered clouds', pop: 0.10 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.14 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.16 },
      { main: 'Clouds', desc: 'overcast clouds', pop: 0.20 },
      { main: 'Clouds', desc: 'broken clouds', pop: 0.18 },
      { main: 'Clouds', desc: 'scattered clouds', pop: 0.12 }
    ];

    const list = [];
    for (let i = 0; i < 26; i++) {
      const prof = profiles[i];
      const dt = nowSec + (i + 1) * 3 * 3600;
      const t = temps[i];
      list.push({
        dt,
        main: { temp: t, temp_min: t - 2, temp_max: t + 2, pressure: i < 8 ? 1019 : 1021 },
        weather: [{ main: prof.main, description: prof.desc, icon: '04n' }],
        pop: prof.pop,
        wind: { speed: 12 - Math.min(5, i * 0.2), deg: 220, gust: 21 - Math.min(6, i * 0.25) }
      });
    }

    const cur = {
      name: SAMPLE_CITY,
      dt: nowSec,
      timezone: -21600,
      main: { temp: 31, feels_like: 23, humidity: 82, pressure: 1017 },
      weather: [{ main: 'Snow', description: 'light snow', icon: '13d' }],
      wind: { speed: 12, deg: 220, gust: 21 },
      clouds: { all: 100 },
      visibility: 9500,
      sys: { sunrise, sunset }
    };

    const fcast = { list, city: { name: SAMPLE_CITY } };
    const air = { list: [{ main: { aqi: 1 }, components: { pm2_5: 8.4 } }] };
    return { cur, fcast, air };
  }

  /* ============================================================
     DATA FETCH
     ============================================================ */
  async function fetchJson(url, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 12000);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchWeatherData() {
    const base = new URLSearchParams({
      lat: WS_CONFIG.lat,
      lon: WS_CONFIG.lon,
      units: WS_CONFIG.units,
      appid: WS_CONFIG.apiKey
    });
    try {
      const [cur, fcast] = await Promise.all([
        fetchJson(`https://api.openweathermap.org/data/2.5/weather?${base.toString()}`),
        fetchJson(`https://api.openweathermap.org/data/2.5/forecast?${base.toString()}`)
      ]);

      let air = null;
      try {
        const airParams = new URLSearchParams({ lat: WS_CONFIG.lat, lon: WS_CONFIG.lon, appid: WS_CONFIG.apiKey });
        air = await fetchJson(`https://api.openweathermap.org/data/2.5/air_pollution?${airParams.toString()}`, 8000);
      } catch (airErr) {
        air = null;
      }

      weatherStore = { cur, fcast };
      airStore = air;
      demoMode = false;
      renderAll();
    } catch (err) {
      const sample = buildSampleData();
      weatherStore = { cur: sample.cur, fcast: sample.fcast };
      airStore = sample.air;
      demoMode = true;
      renderAll();
      console.warn('[SVR7] Live weather data unavailable. Showing sample data.', err && err.message);
    }
  }

  /* ============================================================
     FORECAST GROUPING
     ============================================================ */
  function severityScore(main) {
    const m = (main || '').toLowerCase();
    if (m.includes('thunder') || m.includes('tornado')) return 7;
    if (m.includes('snow') || m.includes('sleet')) return 6;
    if (m.includes('rain')) return 5;
    if (m.includes('drizzle')) return 4;
    if (m.includes('fog') || m.includes('mist') || m.includes('haze') || m.includes('smoke')) return 3;
    if (m.includes('cloud')) return 2;
    return 1;
  }

  function buildForecastDays(fcast) {
    const map = new Map();
    const nowSec = Math.floor(Date.now() / 1000);
    const todayKey = cityDateKey(nowSec);
    (fcast && fcast.list ? fcast.list : []).forEach((item) => {
      const key = cityDateKey(item.dt);
      if (!map.has(key)) map.set(key, { key, dateUnix: item.dt, items: [], temps: [], pops: [] });
      const day = map.get(key);
      day.items.push(item);
      day.temps.push(item.main.temp, item.main.temp_max, item.main.temp_min);
      day.pops.push(item.pop || 0);
    });

    return Array.from(map.values())
      .sort((a, b) => a.dateUnix - b.dateUnix)
      .map((day) => {
        let best = day.items[0];
        let bestScore = -1;
        day.items.forEach((item) => {
          const w = item.weather && item.weather[0];
          const score = severityScore(w && w.main) * 100 + (item.pop || 0) * 40;
          if (score > bestScore) { bestScore = score; best = item; }
        });
        const w = best.weather && best.weather[0];
        const main = (w && w.main) || 'Clouds';
        const desc = (w && w.description) || '';
        return {
          key: day.key,
          dateUnix: day.dateUnix,
          dayLabel: day.key === todayKey ? 'TODAY' : weekdayLabel(day.dateUnix),
          dateLabel: monthDayLabel(day.dateUnix),
          high: Math.round(Math.max.apply(null, day.temps)),
          low: Math.round(Math.min.apply(null, day.temps)),
          pop: Math.round(Math.max.apply(null, day.pops) * 100),
          main,
          desc,
          cond: conditionLabel(main, desc)
        };
      });
  }

  function buildHourly(fcast) {
    const nowSec = Math.floor(Date.now() / 1000);
    const list = (fcast && fcast.list) ? fcast.list : [];
    let items = list.filter((it) => it.dt >= nowSec - 1800).slice(0, 4);
    if (!items.length) items = list.slice(0, 4);
    const sun = weatherStore && weatherStore.cur && weatherStore.cur.sys;
    return items.map((it) => {
      const w = it.weather && it.weather[0];
      let night = cityHour24(it.dt) < 7 || cityHour24(it.dt) >= 18;
      if (sun && sun.sunrise && sun.sunset) {
        const sec = ((it.dt - sun.sunrise) % 86400 + 86400) % 86400;
        night = sec > (sun.sunset - sun.sunrise);
      }
      return {
        dt: it.dt,
        label: shortTimeLabel(it.dt),
        temp: Math.round(it.main.temp),
        pop: Math.round((it.pop || 0) * 100),
        icon: weatherIcon(w && w.main, w && w.description, night)
      };
    });
  }

  function maxPopNextHours(fcast, hours) {
    const nowSec = Math.floor(Date.now() / 1000);
    const list = (fcast && fcast.list) ? fcast.list : [];
    let items = list.filter((it) => it.dt >= nowSec - 1800 && it.dt <= nowSec + hours * 3600);
    if (!items.length) items = list.slice(0, Math.min(3, list.length));
    return items.reduce((m, it) => Math.max(m, it.pop || 0), 0);
  }

  function nextForecastItem(fcast, hoursAhead) {
    const nowSec = Math.floor(Date.now() / 1000);
    const limit = nowSec + (hoursAhead || 12) * 3600;
    const list = (fcast && fcast.list) ? fcast.list : [];
    return list.find((it) => it.dt >= nowSec - 1800 && it.dt <= limit) || list[0] || null;
  }

  /* ============================================================
     RENDER: CURRENT + FORECAST + METRICS
     ============================================================ */
  function getLocName() {
    // The feed is fixed to the Springfield coordinates; OWM can return the county name ("Sangamon") here.
    return SAMPLE_CITY;
  }

  function getAqiInfo(level) {
    const map = {
      1: { label: 'GOOD', color: '#6fe08f' },
      2: { label: 'FAIR', color: '#d8e46a' },
      3: { label: 'MODERATE', color: '#ffc14d' },
      4: { label: 'POOR', color: '#ff8b5c' },
      5: { label: 'VERY POOR', color: '#ff6b7a' }
    };
    return map[level] || null;
  }

  function renderAll() {
    if (!weatherStore || !weatherStore.cur) return;
    const cur = weatherStore.cur;
    const fcast = weatherStore.fcast || { list: [] };
    const main = getMain(cur);
    const desc = getDescription(cur);
    const locName = getLocName();
    const nowSec = Math.floor(Date.now() / 1000);
    const temp = Math.round(cur.main.temp);
    const feels = Math.round(cur.main.feels_like);
    const cond = conditionLabel(main, desc);
    const aqiLevel = airStore && airStore.list && airStore.list[0] && airStore.list[0].main ? airStore.list[0].main.aqi : null;
    const aqiInfo = getAqiInfo(aqiLevel);

    forecastDays = buildForecastDays(fcast);
    // Merge today's remaining periods with the overnight forecast for a useful high / low / precip strip.
    const upcoming = (fcast.list || []).filter((it) => it.dt >= nowSec - 1800);
    const overnightCandidates = [];
    upcoming.slice(0, 6).forEach((it) => { overnightCandidates.push(it.main.temp, it.main.temp_min); });
    const popView = Math.round(maxPopNextHours(fcast, 24) * 100);
    if (forecastDays.length) {
      const baseHigh = Math.max(forecastDays[0].high, temp);
      const viewLow = overnightCandidates.length ? Math.round(Math.min.apply(null, overnightCandidates)) : forecastDays[0].low;
      forecastDays[0] = Object.assign({}, forecastDays[0], { high: baseHigh, low: Math.min(baseHigh, viewLow), pop: popView });
    }
    const today = forecastDays[0] || null;
    const sunrise = cur.sys && cur.sys.sunrise ? cur.sys.sunrise : null;
    const sunset = cur.sys && cur.sys.sunset ? cur.sys.sunset : null;
    const isNight = sunrise && sunset ? (nowSec < sunrise || nowSec > sunset) : (cityHour24(nowSec) < 7 || cityHour24(nowSec) >= 18);

    // Source badge
    const badge = $('on8s-badge');
    const sourceLabel = $('source-label');
    if (demoMode) {
      badge.dataset.source = 'demo';
      badge.title = 'Weather service unavailable. Showing sample data.';
      sourceLabel.textContent = 'SAMPLE DATA • LOCAL ON THE 8s';
    } else {
      badge.dataset.source = 'live';
      badge.title = 'Live weather data from OpenWeather';
      sourceLabel.textContent = 'LOCAL ON THE 8s';
    }

    // Intro status line
    const introLive = $('intro-live-text');
    if (introLive) introLive.textContent = `${demoMode ? 'SAMPLE DATA • ' : ''}${locName.toUpperCase()} • ${temp}°F • ${cond}`;

    // Header
    $('tele-location-banner').textContent = `${locName.toUpperCase()}, IL • LOCAL FORECAST`;

    // Hero
    $('current-icon').innerHTML = weatherIcon(main, desc, isNight);
    $('val-temp').textContent = String(temp);
    $('val-cond').textContent = cond;
    $('val-cond').title = cond;
    $('val-feels').textContent = `${feels}°`;
    $('val-summary').textContent = summaryLine(cur, aqiLevel);

    // Range strip
    $('val-high').textContent = today ? `${today.high}°` : '--°';
    $('val-low').textContent = today ? `${today.low}°` : '--°';
    $('val-pop').textContent = today ? `${today.pop}%` : '--%';

    // Metric tiles
    const hum = cur.main.humidity;
    $('val-hum').textContent = hum != null ? String(hum) : '--';
    $('val-dew').textContent = dewPointF(cur.main.temp, hum || 50);

    const windDeg = (cur.wind && cur.wind.deg != null) ? cur.wind.deg : 0;
    const windSpeed = cur.wind && cur.wind.speed != null ? cur.wind.speed : 0;
    $('wind-arrow').style.transform = `rotate(${windDeg + 180}deg)`;
    $('wind-arrow').title = `Wind blowing toward ${compassFromDeg(windDeg + 180)}`;
    $('val-wind').textContent = `${compassFromDeg(windDeg)} ${Math.round(windSpeed)}`;

    let gust = cur.wind && cur.wind.gust != null ? cur.wind.gust : null;
    if (gust == null && fcast.list && fcast.list[0] && fcast.list[0].wind && fcast.list[0].wind.gust != null) gust = fcast.list[0].wind.gust;
    $('val-gust').textContent = gust != null ? String(Math.round(gust)) : '--';

    const pressureIn = cur.main.pressure * 0.02953;
    $('val-baro').textContent = pressureIn.toFixed(2);
    const nextItem = nextForecastItem(fcast, 6);
    const trendInfo = formatPressureTrend(nextItem ? (nextItem.main.pressure - cur.main.pressure) : 0);
    const trendEl = $('val-trend');
    trendEl.textContent = trendInfo.arrow;
    trendEl.className = `trend ${trendInfo.cls}`;
    trendEl.title = trendInfo.cls === 'up' ? 'Pressure rising' : trendInfo.cls === 'down' ? 'Pressure falling' : 'Pressure steady';

    const visM = cur.visibility;
    if (visM == null) $('val-vis').textContent = '--';
    else {
      const mi = visM / 1609.344;
      $('val-vis').textContent = mi >= 9.95 ? '10' : mi.toFixed(1);
    }

    const clouds = cur.clouds && cur.clouds.all != null ? cur.clouds.all : null;
    $('val-clouds').textContent = clouds != null ? String(clouds) : '--';

    const aqiTile = $('tile-aqi');
    aqiTile.className = 'metric-tile' + (aqiLevel ? ` aqi-${aqiLevel}` : '');
    if (aqiInfo) {
      $('val-aqi').textContent = aqiInfo.label;
      $('val-aqi').style.color = aqiInfo.color;
      $('val-aqi-label').textContent = `LEVEL ${aqiLevel}`;
    } else {
      $('val-aqi').textContent = 'N/A';
      $('val-aqi').style.color = '';
      $('val-aqi-label').textContent = 'NO DATA';
    }

    // Sun / daylight
    if (sunrise && sunset) {
      $('val-sunrise').textContent = timeLabel(sunrise);
      $('val-sunset').textContent = timeLabel(sunset);
      const dayLen = Math.max(1, sunset - sunrise);
      const frac = clamp((nowSec - sunrise) / dayLen, 0, 1);
      $('daylight-fill').style.width = `${(frac * 100).toFixed(1)}%`;
      $('daylight-dot').style.left = `${(frac * 100).toFixed(1)}%`;
      $('val-daylight').textContent = `${durationLabel(dayLen / 60)} OF DAYLIGHT`;
      $('val-solar').textContent = `SOLAR NOON ${timeLabel(Math.round((sunrise + sunset) / 2))}`;
    } else {
      $('val-sunrise').textContent = '--:--';
      $('val-sunset').textContent = '--:--';
      $('val-daylight').textContent = 'DAYLIGHT DATA UNAVAILABLE';
      $('val-solar').textContent = 'SOLAR NOON --:--';
    }

    // 3-day outlook cards
    const forecastEl = $('forecast-container');
    const cards = forecastDays.slice(0, 3);
    if (!cards.length) {
      forecastEl.innerHTML = '<div class="fc-card"><div class="fc-cond">FORECAST DATA UNAVAILABLE</div></div>';
    } else {
      forecastEl.innerHTML = cards.map((d, i) => `
        <div class="fc-card${i === 0 ? ' today' : ''}">
          <div class="fc-row">
            <div class="fc-day"><b>${d.dayLabel}</b><span>${d.dateLabel}</span></div>
            <div class="fc-icon">${weatherIcon(d.main, d.desc, false)}</div>
            <div class="fc-temps"><b class="hi">H ${d.high}°</b><span class="lo">L ${d.low}°</span></div>
          </div>
          <div class="fc-cond">${d.cond}</div>
          <div class="fc-pop"><span class="fc-pop-label">PRECIP</span><div class="pop-track"><i style="width:${d.pop}%"></i></div><b>${d.pop}%</b></div>
        </div>`).join('');
    }

    // Hourly strip
    const hourly = buildHourly(fcast);
    const hourlyEl = $('hourly-container');
    if (!hourly.length) {
      hourlyEl.innerHTML = '<div class="hour-item"><span class="hour-time">--</span></div>';
    } else {
      hourlyEl.innerHTML = hourly.map((h) => `
        <div class="hour-item">
          <span class="hour-time">${h.label}</span>
          <div class="hour-icon">${h.icon}</div>
          <b class="hour-temp">${h.temp}°</b>
          <span class="hour-pop">${h.pop}%</span>
        </div>`).join('');
    }
    $('outlook-updated').textContent = `UPDATED ${timeLabel(nowSec)} • ${demoMode ? 'SAMPLE DATA' : 'LIVE FEED'}`;

    // Radar model + ticker
    radarModel = buildRadarModel(cur, fcast, Date.now());
    renderRadarReadout();
    updateStageChrome();
    updateCycleUI();
    setTickerText(buildTickerText(cur, today, aqiInfo));
    updateClock();
  }

  function buildTickerText(cur, today, aqiInfo) {
    const locName = getLocName().toUpperCase();
    const main = getMain(cur);
    const cond = conditionLabel(main, getDescription(cur));
    const windDeg = cur.wind && cur.wind.deg != null ? cur.wind.deg : 0;
    const windSpeed = Math.round((cur.wind && cur.wind.speed) || 0);
    const parts = [];
    if (demoMode) parts.push('SAMPLE DATA — LIVE WEATHER FEED UNAVAILABLE');
    parts.push('SANGAMON VALLEY LOCAL FORECAST');
    parts.push(`${locName}: ${Math.round(cur.main.temp)}°F AND ${cond}`);
    parts.push(`FEELS LIKE ${Math.round(cur.main.feels_like)}°`);
    parts.push(`WINDS ${compassFromDeg(windDeg)} ${windSpeed} MPH`);
    parts.push(`HUMIDITY ${cur.main.humidity}%`);
    parts.push(`BAROMETER ${(cur.main.pressure * 0.02953).toFixed(2)} INCHES`);
    if (aqiInfo) parts.push(`AIR QUALITY ${aqiInfo.label}`);
    if (today) parts.push(`TODAY: ${today.cond}, HIGH ${today.high}, LOW ${today.low}, ${today.pop}% CHANCE OF PRECIP`);
    forecastDays.slice(1, 3).forEach((d) => parts.push(`${d.dayLabel}: ${d.cond}, HIGH ${d.high}, LOW ${d.low}, ${d.pop}% PRECIP`));
    parts.push('STAY WITH CHANNEL 7 FOR YOUR LOCAL WEATHER TELECAST');
    return parts.join('  •  ');
  }

  /* ============================================================
     RADAR MODEL + READOUT
     ============================================================ */
  function makeRng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  const SNOW_BASES = [
    [-90.70, 38.95], [-90.15, 39.40], [-89.76, 39.74], [-89.28, 40.02],
    [-88.72, 40.34], [-88.18, 40.68], [-87.72, 41.02], [-89.08, 41.03],
    [-88.55, 39.42], [-90.38, 40.22], [-88.95, 40.78]
  ];
  const RAIN_BASES = [
    [-90.82, 38.52], [-90.30, 38.90], [-89.90, 39.28], [-89.52, 39.62],
    [-89.08, 39.96], [-88.62, 40.34], [-88.12, 40.68], [-88.92, 38.84],
    [-89.78, 40.26], [-88.42, 39.72]
  ];

  function buildRadarModel(cur, fcast, nowMs) {
    const main = getMain(cur).toLowerCase();
    const temp = cur.main.temp;
    const popNext = maxPopNextHours(fcast, 12);
    const popWide = maxPopNextHours(fcast, 36);
    const pop6 = maxPopNextHours(fcast, 6);
    const wet = main.includes('rain') || main.includes('drizzle') || main.includes('thunder');
    const snowish = main.includes('snow') || main.includes('sleet');
    let kind = 'none';
    if (snowish) kind = 'snow';
    else if ((wet || popNext >= 0.2 || popWide >= 0.4) && temp <= 34) kind = 'snow';
    else if (wet || popNext >= 0.2 || popWide >= 0.4) kind = 'rain';

    const rng = makeRng(Math.floor(nowMs / 86400000) + (kind === 'snow' ? 17 : 31) + Math.round(popNext * 100) + Math.round(temp));
    const cells = [];
    if (kind !== 'none') {
      const strong = main.includes('thunder') || (kind === 'rain' && popNext >= 0.65);
      let count;
      let bases;
      if (kind === 'snow') {
        count = snowish ? 9 : (popNext >= 0.5 ? 7 : 5);
        bases = SNOW_BASES;
      } else {
        count = strong ? 8 : (popNext >= 0.6 ? 7 : 5);
        bases = RAIN_BASES;
      }
      for (let i = 0; i < count && i < bases.length; i++) {
        const base = bases[i];
        const lon = base[0] + (rng() - 0.5) * 0.26;
        const lat = base[1] + (rng() - 0.5) * 0.22;
        let intensity;
        if (kind === 'snow') intensity = snowish ? 0.4 + rng() * 0.42 : 0.28 + rng() * 0.22;
        else intensity = strong ? 0.52 + rng() * 0.42 : 0.34 + rng() * 0.26;
        const r = (kind === 'snow' ? 0.24 + rng() * 0.26 : 0.22 + rng() * 0.28) * (strong ? 1.08 : 1);
        cells.push({
          lon, lat, r, intensity,
          phase: rng() * Math.PI * 2,
          lobes: [
            { dx: -0.34 + rng() * 0.12, dy: 0.08 + rng() * 0.1, rf: 0.9 },
            { dx: 0.34 - rng() * 0.1, dy: -0.14 + rng() * 0.1, rf: 0.8 },
            { dx: 0.04 + (rng() - 0.5) * 0.2, dy: 0.26, rf: 0.72 }
          ]
        });
      }
    }

    const score = cells.reduce((sum, c) => sum + c.intensity, 0);
    let near = false;
    let nearHeavy = false;
    cells.forEach((c) => {
      const dx = (c.lon - SAMPLE_COORDS.lon) * 0.77;
      const dy = c.lat - SAMPLE_COORDS.lat;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < c.r * 1.15 + 0.03) {
        near = true;
        if (c.intensity >= 0.68) nearHeavy = true;
      }
    });

    const region = !cells.length ? 'QUIET' : score >= 5.6 ? 'WIDESPREAD' : score >= 2.0 ? 'SCATTERED' : 'ISOLATED';
    const nearText = near ? (kind === 'snow' ? 'SNOW' : (nearHeavy ? 'HEAVY RAIN' : 'RAIN')) : 'DRY';
    const maxI = cells.reduce((m, c) => Math.max(m, c.intensity), 0);
    let tops = '—';
    if (cells.length) {
      if (kind === 'snow') tops = `${Math.round(12 + maxI * 14)}K FT`;
      else if (main.includes('thunder')) tops = `${Math.round(34 + maxI * 12)}K FT`;
      else tops = `${Math.round(18 + maxI * 18)}K FT`;
    }

    const windDeg = cur.wind && cur.wind.deg != null ? cur.wind.deg : 225;
    const windSpeed = Math.round((cur.wind && cur.wind.speed) || 0);
    const motion = windSpeed < 1 ? 'LIGHT & VARIABLE' : `${compassFromDeg(windDeg)} → ${compassFromDeg(windDeg + 180)}  ${windSpeed} MPH`;

    return { kind, cells, popNext, pop6, near, region, nearText, tops, motion, windDeg, windSpeed, epoch: performance.now(), maxI };
  }

  function renderRadarReadout() {
    if (!radarModel) return;
    $('rr-near').textContent = radarModel.nearText;
    $('rr-region').textContent = radarModel.region;
    $('rr-motion').textContent = radarModel.motion;
    $('rr-tops').textContent = radarModel.tops;

    const scale = $('legend-scale');
    scale.className = 'legend-scale' + (radarModel.kind === 'snow' ? ' snow' : radarModel.kind === 'none' ? ' none' : '');
    $('legend-label').textContent = radarModel.kind === 'snow' ? 'SNOW INTENSITY' : radarModel.kind === 'rain' ? 'RAIN INTENSITY' : 'PRECIPITATION';
  }

  /* ============================================================
     STAGE MODE + AUTO CYCLE
     ============================================================ */
  function updateStageChrome() {
    const isRadar = currentStageMode === 'radar';
    const cur = weatherStore && weatherStore.cur;
    const locName = getLocName();
    const cond = cur ? conditionLabel(getMain(cur), getDescription(cur)) : '';
    const temp = cur ? Math.round(cur.main.temp) : null;

    $('stage-kicker').textContent = isRadar ? 'RADAR' : 'LIVE LOOK';
    $('stage-label').textContent = isRadar ? 'REGIONAL RADAR' : 'SANGAMON VALLEY';
    $('stage-sub').textContent = isRadar
      ? 'CENTRAL ILLINOIS • SIMULATED COMPOSITE'
      : `${locName.toUpperCase()}, IL • ${cond}`;
    $('radar-readout').hidden = !isRadar;
    $('radar-legend').hidden = !isRadar;
    $('scene-caption').hidden = isRadar;
    if (cur) $('scene-caption-text').textContent = `${locName.toUpperCase()}, IL • ${cond} • ${temp}°F`;

    document.querySelectorAll('.stage-tab').forEach((tab) => {
      const active = tab.dataset.mode === currentStageMode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    });
  }

  function switchStage(mode) {
    if (mode !== 'radar' && mode !== 'scene') return;
    currentStageMode = mode;
    lastStageSwitch = Date.now();
    updateStageChrome();
    updateCycleUI();
  }

  function updateCycleUI() {
    const total = WS_CONFIG.toggleStageMs;
    const elapsed = introDismissed ? (Date.now() - lastStageSwitch) : 0;
    const remaining = clamp(total - elapsed, 0, total);
    const secs = Math.ceil(remaining / 1000);
    const mm = Math.floor(secs / 60);
    const ss = secs % 60;
    $('cycle-time').textContent = `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    $('cycle-fill').style.width = `${clamp((elapsed / total) * 100, 0, 100).toFixed(1)}%`;
  }

  function tickCycle() {
    updateCycleUI();
    if (!introDismissed || isRecapActive) return;
    if (Date.now() - lastStageSwitch >= WS_CONFIG.toggleStageMs) {
      switchStage(currentStageMode === 'radar' ? 'scene' : 'radar');
    }
  }

  /* ============================================================
     CANVAS SETUP + VIEWPORT FIT
     ============================================================ */
  const canvas = $('tele-center-canvas');
  const ctx = canvas.getContext('2d');
  const VIEW_SCALE = 2;
  let VIEW_W = 636;
  let VIEW_H = 552;
  let pixelRender = null;

  function fitScreen() {
    const wrap = $('tv-wrap');
    const frame = $('telecast-frame');
    const s = wrap.clientWidth / DESIGN_W;
    frame.style.transform = `scale(${s})`;
  }

  function setupCanvas() {
    const stage = $('center-stage');
    const w = stage.clientWidth || 636;
    const h = stage.clientHeight || 552;
    VIEW_W = w;
    VIEW_H = h;
    const pw = Math.round(w * VIEW_SCALE);
    const ph = Math.round(h * VIEW_SCALE);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    stageReady = true;
  }

  /* ============================================================
     RADAR MAP
     ============================================================ */
  const RADAR_GEO = { latMin: 36.92, latMax: 42.66, lonCenter: -89.35, cosLat: 0.77, topPad: 58, bottomPad: 24 };

  const RADAR_CITIES = [
    { name: 'CHICAGO', lat: 41.8781, lon: -87.6298, off: -3, align: 'left', dx: 8, dy: 4 },
    { name: 'ROCKFORD', lat: 42.2711, lon: -89.0940, off: -5, align: 'left', dx: 8, dy: 4 },
    { name: 'PEORIA', lat: 40.6936, lon: -89.5890, off: -1, align: 'right', dx: -8, dy: 4 },
    { name: 'BLOOMINGTON', lat: 40.4842, lon: -88.9937, off: -2, align: 'center', dx: 0, dy: 17 },
    { name: 'CHAMPAIGN', lat: 40.1164, lon: -88.2434, off: -1, align: 'left', dx: 8, dy: 5 },
    { name: 'SPRINGFIELD', lat: 39.7817, lon: -89.6501, off: 0, align: 'center', dx: 0, dy: 21, primary: true },
    { name: 'DECATUR', lat: 39.8403, lon: -88.9548, off: 0, align: 'left', dx: 10, dy: 2 },
    { name: 'QUINCY', lat: 39.9356, lon: -91.4099, off: 1, align: 'left', dx: 8, dy: 4 },
    { name: 'ST. LOUIS', lat: 38.6270, lon: -90.1994, off: 2, align: 'left', dx: 8, dy: 5 }
  ];

  const STATE_LABELS = [
    { text: 'WISCONSIN', lon: -89.85, lat: 42.585 },
    { text: 'IOWA', lon: -91.18, lat: 41.45 },
    { text: 'MISSOURI', lon: -91.12, lat: 38.78 },
    { text: 'INDIANA', lon: -87.03, lat: 39.72 }
  ];

  const ILLINOIS_RIVER = [
    [41.68, -88.02], [41.55, -88.36], [41.36, -88.66], [41.10, -88.92],
    [40.86, -89.18], [40.62, -89.56], [40.36, -89.84], [40.12, -90.05],
    [39.92, -90.36], [39.72, -90.52], [39.42, -90.62], [39.12, -90.48], [38.86, -90.32]
  ];

  const LAKE_MICHIGAN = [
    [-87.82, 42.66], [-87.78, 42.30], [-87.66, 42.05], [-87.56, 41.86],
    [-87.53, 41.72], [-87.24, 41.61], [-87.10, 42.66]
  ];

  function getRadarLayout(w, h) {
    const topY = RADAR_GEO.topPad;
    const scale = (h - RADAR_GEO.topPad - RADAR_GEO.bottomPad) / (RADAR_GEO.latMax - RADAR_GEO.latMin);
    const cx = w * 0.64;
    return {
      cx, topY, scale,
      project(lon, lat) {
        return [
          cx + (lon - RADAR_GEO.lonCenter) * RADAR_GEO.cosLat * scale,
          topY + (RADAR_GEO.latMax - lat) * scale
        ];
      }
    };
  }

  function setCanvasLetterSpacing(value) {
    if ('letterSpacing' in ctx) ctx.letterSpacing = value;
  }

  function drawRadar(ts) {
    const w = VIEW_W;
    const h = VIEW_H;
    const t = ts / 1000;
    const L = getRadarLayout(w, h);
    const proj = L.project;
    const [sx, sy] = proj(-89.34, 40.15);
    const cur = weatherStore && weatherStore.cur ? weatherStore.cur : null;
    const radar = radarModel || { kind: 'none', cells: [], windDeg: 225 };

    ctx.setTransform(VIEW_SCALE, 0, 0, VIEW_SCALE, 0, 0);
    ctx.clearRect(0, 0, w, h);

    /* --- deep broadcast background --- */
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0c1f43');
    bg.addColorStop(0.52, '#07152f');
    bg.addColorStop(1, '#030916');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(L.cx, h * 0.47, 10, L.cx, h * 0.5, w * 0.55);
    glow.addColorStop(0, 'rgba(48, 104, 204, 0.24)');
    glow.addColorStop(0.55, 'rgba(24, 58, 128, 0.1)');
    glow.addColorStop(1, 'rgba(5, 12, 28, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    /* --- graticule --- */
    ctx.strokeStyle = 'rgba(88, 136, 218, 0.075)';
    ctx.lineWidth = 1;
    for (let lon = -92; lon <= -87; lon++) {
      const x = proj(lon, 40)[0];
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let lat = 37; lat <= 43; lat++) {
      const y = proj(-89.35, lat)[1];
      ctx.beginPath(); ctx.moveTo(L.cx - 215, y); ctx.lineTo(L.cx + 215, y); ctx.stroke();
    }

    /* --- neighboring state labels --- */
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 12px "Archivo Narrow", Arial, sans-serif';
    setCanvasLetterSpacing('3px');
    STATE_LABELS.forEach((label) => {
      const [x, y] = proj(label.lon, label.lat);
      ctx.fillStyle = 'rgba(150, 190, 250, 0.27)';
      ctx.fillText(label.text, x, y);
    });
    setCanvasLetterSpacing('0px');
    ctx.restore();

    /* --- Lake Michigan --- */
    ctx.save();
    ctx.beginPath();
    LAKE_MICHIGAN.forEach((pt, i) => {
      const [x, y] = proj(pt[0], pt[1]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.closePath();
    const lakeGrad = ctx.createLinearGradient(L.cx + 100, 50, L.cx + 180, 220);
    lakeGrad.addColorStop(0, '#0e427f');
    lakeGrad.addColorStop(1, '#082b59');
    ctx.fillStyle = lakeGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(86, 154, 240, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    /* --- Illinois: real county outlines --- */
    ctx.save();
    const countyPath = new Path2D();
    if (typeof IL_COUNTIES !== 'undefined') {
      for (let r = 0; r < IL_COUNTIES.length; r++) {
        const ring = IL_COUNTIES[r];
        for (let i = 0; i < ring.length; i += 2) {
          const p = proj(ring[i], ring[i + 1]);
          if (i === 0) countyPath.moveTo(p[0], p[1]); else countyPath.lineTo(p[0], p[1]);
        }
        countyPath.closePath();
      }
    }
    const stateGrad = ctx.createLinearGradient(0, L.topY, 0, L.topY + (h - L.topY - 24));
    stateGrad.addColorStop(0, '#1a3a6f');
    stateGrad.addColorStop(0.5, '#142f5e');
    stateGrad.addColorStop(1, '#0e2348');
    ctx.fillStyle = stateGrad;
    ctx.fill(countyPath, 'nonzero');

    // subtle inner texture: diagonal stripes
    ctx.save();
    ctx.clip(countyPath, 'nonzero');
    ctx.strokeStyle = 'rgba(120, 170, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let d = -h; d < w; d += 11) {
      ctx.beginPath(); ctx.moveTo(d, 0); ctx.lineTo(d + h, h); ctx.stroke();
    }
    ctx.restore();

    // county borders
    ctx.strokeStyle = 'rgba(117, 164, 248, 0.34)';
    ctx.lineWidth = 0.75;
    ctx.stroke(countyPath);

    // state outline glow
    const outlinePath = new Path2D();
    if (typeof IL_OUTLINE !== 'undefined') {
      for (let l = 0; l < IL_OUTLINE.length; l++) {
        const loop = IL_OUTLINE[l];
        for (let i = 0; i < loop.length; i++) {
          const p = proj(loop[i][0], loop[i][1]);
          if (i === 0) outlinePath.moveTo(p[0], p[1]); else outlinePath.lineTo(p[0], p[1]);
        }
      }
    }
    ctx.strokeStyle = 'rgba(128, 194, 255, 0.95)';
    ctx.lineWidth = 1.5;
    ctx.shadowColor = 'rgba(70, 150, 255, 0.85)';
    ctx.shadowBlur = 8;
    ctx.stroke(outlinePath);
    ctx.shadowBlur = 0;
    ctx.stroke(outlinePath);
    ctx.restore();

    /* --- Illinois River --- */
    ctx.save();
    ctx.beginPath();
    ILLINOIS_RIVER.forEach((pt, i) => {
      const [x, y] = proj(pt[0], pt[1]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(96, 168, 255, 0.38)';
    ctx.lineWidth = 1.25;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    /* --- Lake Michigan label (after the state fill so it stays readable) --- */
    ctx.save();
    ctx.font = 'italic 700 8.5px "Archivo Narrow", Arial, sans-serif';
    ctx.fillStyle = 'rgba(137, 190, 255, 0.72)';
    ctx.textAlign = 'center';
    setCanvasLetterSpacing('1.3px');
    const [lakeLabelX, lakeLabelY] = proj(-87.27, 42.20);
    ctx.fillText('LAKE', lakeLabelX, lakeLabelY - 6);
    ctx.fillText('MICHIGAN', lakeLabelX, lakeLabelY + 6);
    setCanvasLetterSpacing('0px');
    ctx.restore();

    /* --- radar range rings centered on the ILX site --- */
    ctx.save();
    ctx.setLineDash([3, 5]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(124, 194, 255, 0.15)';
    [0.78, 1.5, 2.3].forEach((deg) => {
      ctx.beginPath();
      ctx.arc(sx, sy, deg * L.scale, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    ctx.restore();

    /* --- precipitation echoes (simulated from forecast data) --- */
    drawRadarEchoes(ctx, radar, L, proj, t, ts);

    /* --- radar sweep --- */
    const sweepAng = ((t * 0.82) % (Math.PI * 2)) - Math.PI / 2;
    const trail = 0.72;
    const rSweep = 2.38 * L.scale;
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx, sy, rSweep, 0, Math.PI * 2);
    ctx.clip();
    if (typeof ctx.createConicGradient === 'function') {
      const frac = trail / (Math.PI * 2);
      const cone = ctx.createConicGradient(sweepAng - trail, sx, sy);
      cone.addColorStop(0, 'rgba(96, 222, 255, 0)');
      cone.addColorStop(frac * 0.5, 'rgba(96, 222, 255, 0.035)');
      cone.addColorStop(frac * 0.86, 'rgba(104, 228, 255, 0.14)');
      cone.addColorStop(frac, 'rgba(122, 238, 255, 0.27)');
      cone.addColorStop(Math.min(1, frac + 0.002), 'rgba(96, 222, 255, 0)');
      cone.addColorStop(1, 'rgba(96, 222, 255, 0)');
      ctx.fillStyle = cone;
      ctx.fillRect(sx - rSweep, sy - rSweep, rSweep * 2, rSweep * 2);
    }
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = 'rgba(140, 242, 255, 0.42)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + Math.cos(sweepAng) * rSweep, sy + Math.sin(sweepAng) * rSweep);
    ctx.stroke();
    ctx.restore();

    /* --- cities + temperatures --- */
    const baseTemp = cur ? Math.round(cur.main.temp) : null;
    RADAR_CITIES.forEach((c) => {
      const [x, y] = proj(c.lon, c.lat);
      const tempText = baseTemp == null ? '--°' : `${baseTemp + c.off}°`;
      const isPrimary = !!c.primary;
      ctx.save();
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = c.align;

      if (isPrimary) {
        const pulse = 9 + Math.sin(t * 3) * 2.2;
        ctx.beginPath();
        ctx.arc(x, y, pulse, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 201, 40, 0.42)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ffc928';
        ctx.shadowColor = 'rgba(255, 201, 40, 0.95)';
        ctx.shadowBlur = 10;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.arc(x, y, 1.6, 0, Math.PI * 2);
        ctx.fillStyle = '#fff9d6';
        ctx.fill();
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.8)';
        ctx.shadowBlur = 4;
        ctx.fillStyle = 'rgba(5, 12, 28, 0.9)';
        ctx.fillRect(x - 4, y - 4, 8, 8);
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#ffd23f';
        ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
        ctx.lineWidth = 0.7;
        ctx.strokeRect(x - 2.5, y - 2.5, 5, 5);
      }

      const tx = x + (c.dx || 0);
      const ty = y + (c.dy || 0);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.95)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1;
      ctx.font = isPrimary ? '700 15px "Archivo Narrow", Arial, sans-serif' : '700 12.5px "Archivo Narrow", Arial, sans-serif';
      ctx.fillStyle = isPrimary ? '#ffffff' : '#f1f6ff';
      ctx.fillText(c.name, tx, ty);
      ctx.font = isPrimary ? '700 13.5px "Share Tech Mono", monospace' : '700 12px "Share Tech Mono", monospace';
      ctx.fillStyle = isPrimary ? '#ffe15a' : '#ffd84a';
      ctx.fillText(tempText, tx, ty + (isPrimary ? 14 : 13));
      ctx.restore();
    });

    /* --- soft top/bottom shading for overlay legibility --- */
    const topShade = ctx.createLinearGradient(0, 0, 0, 76);
    topShade.addColorStop(0, 'rgba(3, 8, 20, 0.55)');
    topShade.addColorStop(1, 'rgba(3, 8, 20, 0)');
    ctx.fillStyle = topShade;
    ctx.fillRect(0, 0, w, 76);
    const botShade = ctx.createLinearGradient(0, h - 64, 0, h);
    botShade.addColorStop(0, 'rgba(3, 8, 20, 0)');
    botShade.addColorStop(1, 'rgba(3, 8, 20, 0.62)');
    ctx.fillStyle = botShade;
    ctx.fillRect(0, h - 64, w, 64);
  }

  function echoColorStops(kind, intensity, alpha) {
    const a = clamp(alpha, 0, 1);
    if (kind === 'snow') {
      if (intensity >= 0.58) {
        return [[0, `rgba(255,255,255,${0.8 * a})`], [0.26, `rgba(172,236,255,${0.62 * a})`], [0.55, `rgba(84,166,255,${0.38 * a})`], [0.85, `rgba(40,100,225,${0.12 * a})`], [1, 'rgba(40,100,225,0)']];
      }
      return [[0, `rgba(200,242,255,${0.56 * a})`], [0.36, `rgba(108,186,255,${0.4 * a})`], [0.72, `rgba(60,120,255,${0.16 * a})`], [1, 'rgba(60,120,255,0)']];
    }
    if (intensity >= 0.78) {
      return [[0, `rgba(255,72,96,${0.82 * a})`], [0.24, `rgba(255,158,48,${0.66 * a})`], [0.5, `rgba(255,226,62,${0.5 * a})`], [0.78, `rgba(62,216,112,${0.32 * a})`], [1, 'rgba(62,216,112,0)']];
    }
    if (intensity >= 0.55) {
      return [[0, `rgba(255,222,68,${0.74 * a})`], [0.36, `rgba(253,196,54,${0.52 * a})`], [0.66, `rgba(64,214,114,${0.36 * a})`], [1, 'rgba(64,214,114,0)']];
    }
    return [[0, `rgba(98,230,122,${0.56 * a})`], [0.42, `rgba(48,204,118,${0.4 * a})`], [0.78, `rgba(36,160,138,${0.16 * a})`], [1, 'rgba(36,160,138,0)']];
  }

  function drawRadarEchoes(c, radar, L, proj, t, ts) {
    if (!radar.cells || !radar.cells.length) return;
    const elapsed = Math.max(0, (ts - radar.epoch) / 1000);
    const drift = elapsed * 0.038; // px per second: slow forecast-cell drift
    const toRad = ((radar.windDeg + 180) * Math.PI) / 180;
    const dirX = Math.sin(toRad);
    const dirY = -Math.cos(toRad);
    const sorted = radar.cells.slice().sort((a, b) => a.intensity - b.intensity);

    c.save();
    sorted.forEach((cell) => {
      const [x0, y0] = proj(cell.lon, cell.lat);
      const x = x0 + dirX * drift;
      const y = y0 + dirY * drift;
      const pulse = 0.94 + 0.06 * Math.sin(t / 950 + cell.phase);
      const stops = echoColorStops(radar.kind, cell.intensity, pulse);
      cell.lobes.forEach((lobe) => {
        const lx = x + lobe.dx * cell.r * L.scale;
        const ly = y + lobe.dy * cell.r * L.scale + Math.sin(t / 1400 + cell.phase + lobe.dx) * 1.2;
        const rr = cell.r * L.scale * lobe.rf;
        const grad = c.createRadialGradient(lx, ly, 0, lx, ly, rr);
        stops.forEach((s) => grad.addColorStop(s[0], s[1]));
        c.fillStyle = grad;
        c.beginPath();
        c.arc(lx, ly, rr, 0, Math.PI * 2);
        c.fill();
      });
      // tiny bright core for the strongest cells
      if (cell.intensity >= 0.72) {
        const core = c.createRadialGradient(x, y, 0, x, y, cell.r * L.scale * 0.34);
        if (radar.kind === 'snow') {
          core.addColorStop(0, 'rgba(255,255,255,0.62)');
          core.addColorStop(1, 'rgba(255,255,255,0)');
        } else {
          core.addColorStop(0, 'rgba(255,90,90,0.62)');
          core.addColorStop(0.6, 'rgba(255,205,70,0.28)');
          core.addColorStop(1, 'rgba(255,205,70,0)');
        }
        c.fillStyle = core;
        c.beginPath();
        c.arc(x, y, cell.r * L.scale * 0.34, 0, Math.PI * 2);
        c.fill();
      }
    });
    c.restore();
  }

  /* ============================================================
     PIXEL-ART LIVE SCENE
     ============================================================ */
  const PIX_W = 330;
  const PIX_H = 286;
  const PIX_HORIZON = 158;
  let pixelCanvas = null;
  let pixelCtx = null;

  const sceneRng = makeRng(7741);
  const PIX_STARS = Array.from({ length: 88 }, () => ({
    x: Math.floor(sceneRng() * PIX_W),
    y: Math.floor(sceneRng() * 140),
    ph: sceneRng() * 6.28,
    big: sceneRng() < 0.14,
    sp: 0.7 + sceneRng() * 1.7
  }));
  const PIX_CLOUDS = Array.from({ length: 11 }, (_, i) => ({
    x: sceneRng() * 520,
    y: 13 + ((i * 19 + sceneRng() * 16) % 112),
    w: 44 + sceneRng() * 56,
    h: 15 + sceneRng() * 12,
    speed: 1.8 + sceneRng() * 3.2,
    phase: sceneRng() * 6.28
  }));
  const PIX_DROPS = Array.from({ length: 84 }, () => ({
    x: sceneRng() * PIX_W, y: sceneRng() * PIX_H,
    len: 5 + sceneRng() * 7, speed: 0.75 + sceneRng() * 0.8
  }));
  const PIX_FLAKES = Array.from({ length: 86 }, () => ({
    x: sceneRng() * PIX_W, y: sceneRng() * PIX_H,
    size: sceneRng() < 0.3 ? 2 : 1, speed: 0.5 + sceneRng() * 1.1,
    phase: sceneRng() * 6.28, drift: 3 + sceneRng() * 6
  }));
  const PIX_PINES = [
    { x: 9, base: 214, h: 58 }, { x: 27, base: 211, h: 44 }, { x: 44, base: 207, h: 36 },
    { x: 298, base: 207, h: 34 }, { x: 313, base: 213, h: 50 }, { x: 325, base: 216, h: 60 }
  ];
  const PIX_GRASS = Array.from({ length: 25 }, (_, i) => ({
    x: 4 + ((i * 23 + sceneRng() * 9) % (PIX_W - 8)),
    h: 5 + sceneRng() * 7,
    ph: sceneRng() * 6.28
  }));

  const SKY_PALETTES = {
    day: ['#1b3c6d', '#29558c', '#3e79ad', '#69a1c6', '#a6cbd6'],
    dawn: ['#1b1944', '#482d61', '#98496b', '#e07859', '#ffc36a'],
    dusk: ['#18163b', '#382259', '#7a305d', '#c64e4b', '#ef9150'],
    night: ['#040915', '#08132c', '#0d1f42', '#142d59', '#1d3b6c']
  };

  function hexToRgb(color) {
    if (color.startsWith('rgb')) {
      const m = color.match(/[\d.]+/g) || [0, 0, 0];
      return [+m[0], +m[1], +m[2]];
    }
    const h = color.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixColor(a, b, amount) {
    const A = hexToRgb(a);
    const B = hexToRgb(b);
    const t = clamp(amount, 0, 1);
    const r = Math.round(A[0] + (B[0] - A[0]) * t);
    const g = Math.round(A[1] + (B[1] - A[1]) * t);
    const bl = Math.round(A[2] + (B[2] - A[2]) * t);
    return `rgb(${r},${g},${bl})`;
  }

  function getPixelCtx() {
    if (!pixelCanvas) {
      pixelCanvas = document.createElement('canvas');
      pixelCanvas.width = PIX_W;
      pixelCanvas.height = PIX_H;
      pixelCtx = pixelCanvas.getContext('2d');
    }
    pixelCtx.imageSmoothingEnabled = false;
    return pixelCtx;
  }

  function pxRect(p, x, y, w, h, color) {
    p.fillStyle = color;
    p.fillRect(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  }

  // Chunky pixel ellipse: 2px rows keep the 16-bit look.
  function pxBlob(p, cx, cy, rx, ry, color, step) {
    const s = step || 2;
    p.fillStyle = color;
    for (let dy = -ry; dy <= ry; dy += s) {
      const yy = dy + s / 2;
      const half = Math.round(rx * Math.sqrt(Math.max(0, 1 - (yy * yy) / (ry * ry))));
      if (half > 0) p.fillRect(Math.round(cx - half), Math.round(cy + dy), half * 2, s);
    }
  }

  function ditherBoundary(p, y, upper, lower) {
    p.fillStyle = lower;
    for (let x = 0; x < PIX_W; x += 4) p.fillRect(x, y - 2, 2, 2);
    p.fillStyle = upper;
    for (let x = 2; x < PIX_W; x += 4) p.fillRect(x, y, 2, 2);
  }

  function getSceneState() {
    const cur = weatherStore.cur;
    const main = getMain(cur).toLowerCase();
    const desc = getDescription(cur).toLowerCase();
    const temp = cur.main.temp;
    const wind = (cur.wind && cur.wind.speed) || 0;
    const nowSec = Date.now() / 1000;
    const sr = (cur.sys && cur.sys.sunrise) || nowSec - 3600;
    const ss = (cur.sys && cur.sys.sunset) || nowSec + 3600;

    const isThunder = main.includes('thunder') || desc.includes('thunder');
    const isSnowFall = main.includes('snow') || main.includes('sleet') || desc.includes('sleet');
    const isRain = main.includes('rain') || main.includes('drizzle') || isThunder;
    const isFog = main.includes('fog') || main.includes('mist') || main.includes('haze') || main.includes('smoke');
    const popNext = maxPopNextHours(weatherStore.fcast, 12);
    const snowGround = isSnowFall || temp <= 32 || (temp <= 35 && popNext >= 0.55);

    let phase = 'day';
    let sunFrac = 0.5;
    let moonFrac = 0.5;
    if (nowSec >= sr && nowSec <= ss) {
      sunFrac = clamp((nowSec - sr) / Math.max(1, ss - sr), 0, 1);
      if (nowSec < sr + 2600) phase = 'dawn';
      else if (nowSec > ss - 3100) phase = 'dusk';
      else phase = 'day';
    } else {
      if (nowSec > ss && nowSec < ss + 3200) phase = 'dusk';
      else if (nowSec < sr && nowSec > sr - 3200) phase = 'dawn';
      else phase = 'night';
      const nightLen = Math.max(1, 86400 - (ss - sr));
      const nightElapsed = nowSec < sr ? nowSec - (ss - 86400) : nowSec - ss;
      moonFrac = clamp(nightElapsed / nightLen, 0, 1);
    }

    let cloudiness = 0.14;
    if (main.includes('cloud') || desc.includes('overcast')) cloudiness = 0.72;
    if (isRain || isSnowFall || isThunder) cloudiness = 0.94;
    if (isFog) cloudiness = 0.76;
    if (main.includes('clear')) cloudiness = 0.08;
    if (desc.includes('few')) cloudiness = 0.34;
    if (desc.includes('scattered')) cloudiness = 0.52;

    return {
      main, desc, temp, wind, nowSec, sr, ss, phase, sunFrac, moonFrac,
      isThunder, isSnowFall, isRain, isFog, snowGround, cloudiness,
      precip: isThunder || isRain ? 'rain' : isSnowFall ? 'snow' : null
    };
  }

  function drawSky(p, S, sky) {
    const top = 0;
    const bottom = PIX_HORIZON + 8;
    const seg = (bottom - top) / sky.length;
    for (let i = 0; i < sky.length; i++) {
      const y0 = Math.round(top + i * seg);
      const y1 = Math.round(top + (i + 1) * seg);
      pxRect(p, 0, y0, PIX_W, y1 - y0, sky[i]);
      if (i < sky.length - 1) ditherBoundary(p, y1, sky[i], sky[i + 1]);
    }
  }

  function skyColorAt(y, sky) {
    const idx = clamp(Math.floor((y / (PIX_HORIZON + 8)) * sky.length), 0, sky.length - 1);
    return sky[idx];
  }

  function drawStars(p, S, t) {
    if (S.cloudiness > 0.7) return;
    const strength = S.phase === 'night' ? 1 : 0.55;
    PIX_STARS.forEach((s) => {
      if (S.phase === 'dawn' && s.x < 140) return;
      const tw = 0.55 + 0.45 * Math.sin(t * s.sp + s.ph);
      if (tw * strength < 0.32) return;
      pxRect(p, s.x, s.y, 1, 1, `rgba(228,238,255,${(0.35 + tw * 0.55) * strength})`);
      if (s.big) {
        pxRect(p, s.x - 1, s.y, 3, 1, `rgba(228,238,255,${0.3 * strength})`);
        pxRect(p, s.x, s.y - 1, 1, 3, `rgba(228,238,255,${0.3 * strength})`);
      }
    });
  }

  function drawSun(p, S, t) {
    const x = Math.round(40 + S.sunFrac * (PIX_W - 80));
    const y = Math.round(PIX_HORIZON - 54 - Math.sin(S.sunFrac * Math.PI) * 68);
    const isLow = S.phase === 'dawn' || S.phase === 'dusk';
    const core = S.phase === 'dawn' ? '#ffe6a0' : S.phase === 'dusk' ? '#ffc66e' : '#ffe06a';
    const edge = S.phase === 'dawn' ? '#ffcf73' : S.phase === 'dusk' ? '#ff9e58' : '#ffc531';
    const haloAlpha = isLow ? 0.1 : 0.075;
    pxBlob(p, x, y, 26, 20, `rgba(255,220,140,${haloAlpha})`, 4);
    pxBlob(p, x, y, 19, 15, `rgba(255,225,150,${haloAlpha * 1.3})`, 4);
    // pixel rays
    p.fillStyle = edge;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.15;
      const r0 = 15 + (i % 2 ? 1 : 0);
      p.fillRect(Math.round(x + Math.cos(a) * r0), Math.round(y + Math.sin(a) * r0 * 0.82), 2, 2);
      p.fillRect(Math.round(x + Math.cos(a) * (r0 + 4)), Math.round(y + Math.sin(a) * (r0 + 4) * 0.82), 2, 2);
    }
    pxBlob(p, x, y, 12, 12, edge, 2);
    pxBlob(p, x - 1, y - 1, 9, 9, core, 2);
    pxBlob(p, x - 3, y - 3, 4, 4, '#fff6cf', 2);
  }

  function drawMoon(p, S, t, sky) {
    const x = Math.round(40 + S.moonFrac * (PIX_W - 80));
    const y = Math.round(PIX_HORIZON - 58 - Math.sin(S.moonFrac * Math.PI) * 52);
    pxBlob(p, x, y, 20, 17, 'rgba(170,205,255,0.07)', 4);
    pxBlob(p, x, y, 11, 11, '#e9f1ff', 2);
    // carve the crescent with the local sky color
    pxBlob(p, x + 5, y - 3, 9, 9, skyColorAt(y - 6, sky), 2);
    pxRect(p, x - 5, y + 2, 2, 2, 'rgba(170,194,230,0.8)');
    pxRect(p, x - 2, y - 5, 2, 1, 'rgba(190,210,240,0.8)');
    // cool moon glow line on the left rim
    pxRect(p, x - 9, y, 1, 4, 'rgba(255,255,255,0.45)');
  }

  function drawPixelCloud(p, x, y, cw, ch, body, shade, hi) {
    x = Math.round(x); y = Math.round(y);
    pxBlob(p, x + cw * 0.50, y + ch * 0.64, cw * 0.47, ch * 0.34, body, 2);
    pxBlob(p, x + cw * 0.24, y + ch * 0.62, cw * 0.23, ch * 0.33, body, 2);
    pxBlob(p, x + cw * 0.43, y + ch * 0.44, cw * 0.27, ch * 0.43, body, 2);
    pxBlob(p, x + cw * 0.65, y + ch * 0.53, cw * 0.25, ch * 0.36, body, 2);
    pxBlob(p, x + cw * 0.50, y + ch * 0.83, cw * 0.39, ch * 0.13, shade, 2);
    pxBlob(p, x + cw * 0.40, y + ch * 0.32, cw * 0.12, ch * 0.08, hi, 2);
  }

  function drawClouds(p, S, t, cloudBody, cloudShade, cloudHi) {
    const showCount = S.cloudiness < 0.25 ? 3 : S.cloudiness < 0.55 ? 6 : S.cloudiness < 0.8 ? 9 : PIX_CLOUDS.length;
    const windBoost = 1 + clamp(S.wind / 30, 0, 0.9);
    for (let i = 0; i < showCount; i++) {
      const c = PIX_CLOUDS[i];
      const speed = c.speed * windBoost * (S.isThunder || S.isRain ? 1.5 : 1);
      const span = PIX_W + c.w + 50;
      const x = ((c.x + t * speed) % span) - c.w - 25;
      const bob = Math.round(Math.sin(t * 0.25 + c.phase) * 1.5);
      drawPixelCloud(p, x, c.y + bob, c.w, c.h, cloudBody, cloudShade, cloudHi);
    }
  }

  function drawBirds(p, S, t) {
    if (S.cloudiness > 0.55 || S.isRain || S.isSnowFall || S.isThunder) return;
    const xs = [60 + ((t * 5.5) % (PIX_W + 80)), 96 + ((t * 4.2 + 40) % (PIX_W + 80)), 124 + ((t * 4.8 + 90) % (PIX_W + 80))];
    const ys = [54, 65, 48];
    for (let i = 0; i < 3; i++) {
      const x = Math.round(xs[i] - 40);
      const y = ys[i] + Math.round(Math.sin(t * 0.9 + i) * 2);
      const flap = Math.sin(t * 6 + i * 1.7) > 0 ? 0 : 2;
      p.fillStyle = S.phase === 'night' ? 'rgba(10,16,32,0.8)' : 'rgba(12,24,46,0.72)';
      p.fillRect(x - 4, y, 3, 1);
      p.fillRect(x - 1, y + flap, 3, 1);
      p.fillRect(x + 2, y, 3, 1);
      if (flap) { p.fillRect(x - 5, y - 1, 2, 1); p.fillRect(x + 4, y - 1, 2, 1); }
    }
  }

  function pxLine(p, x1, y1, x2, y2, color, thick) {
    let x = Math.round(x1), y = Math.round(y1);
    const ex = Math.round(x2), ey = Math.round(y2);
    const dx = Math.abs(ex - x), sx = x < ex ? 1 : -1;
    const dy = -Math.abs(ey - y), sy = y < ey ? 1 : -1;
    let err = dx + dy;
    const t = thick || 1;
    p.fillStyle = color;
    for (let guard = 0; guard < 800; guard++) {
      p.fillRect(x, y, t, t);
      if (x === ex && y === ey) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
  }

  function fillPoly(p, pts, color) {
    p.fillStyle = color;
    p.beginPath();
    pts.forEach((pt, i) => { if (i === 0) p.moveTo(pt[0], pt[1]); else p.lineTo(pt[0], pt[1]); });
    p.closePath();
    p.fill();
  }

  function buildScenePalette(S) {
    const snow = S.snowGround;
    let tint = '#ffffff';
    let amt = 0;
    if (S.phase === 'night') { tint = '#0c1934'; amt = 0.5; }
    else if (S.phase === 'dusk') { tint = '#3a2144'; amt = 0.25; }
    else if (S.phase === 'dawn') { tint = '#4b2c4a'; amt = 0.22; }
    const tone = (hex, extra) => (amt || extra ? mixColor(hex, tint, (amt + (extra || 0))) : hex);

    const haze = { day: '#77889d', dawn: '#7e5a6b', dusk: '#6d4359', night: '#1b2540' }[S.phase];
    let sky = SKY_PALETTES[S.phase].map((c, i) => mixColor(c, haze, S.cloudiness * 0.6 * (0.45 + i / 4)));
    if (S.isThunder) sky = sky.map((c) => mixColor(c, '#000814', 0.22));

    const darkCloud = S.phase === 'night' || S.isThunder;
    let cloudBody = darkCloud ? '#33446a' : (S.isRain || S.isSnowFall) ? '#b3c0d5' : '#e9eff8';
    let cloudShade = darkCloud ? '#1e2c4d' : (S.isRain || S.isSnowFall) ? '#8598b8' : '#93a8c8';
    let cloudHi = darkCloud ? '#526690' : '#ffffff';
    if (S.phase === 'dawn') { cloudBody = '#f0c9c4'; cloudShade = '#a77796'; cloudHi = '#fff0dc'; }
    if (S.phase === 'dusk') { cloudBody = '#d58a82'; cloudShade = '#7d4a70'; cloudHi = '#ffe0b0'; }
    if (S.phase === 'night' && !S.isThunder) { cloudBody = '#2b3d61'; cloudShade = '#192746'; cloudHi = '#48608c'; }
    if (S.isThunder) { cloudBody = S.phase === 'day' ? '#65718c' : '#3e4d6c'; cloudShade = S.phase === 'day' ? '#3a4660' : '#26324f'; cloudHi = S.phase === 'day' ? '#96a3bd' : '#62759a'; }

    const lampOn = S.phase !== 'day' || S.isSnowFall || S.isRain || S.isThunder || S.isFog || S.cloudiness > 0.6;

    return {
      snow, sky, haze, lampOn, cloudBody, cloudShade, cloudHi,
      farHill: tone(snow ? '#9fb6d6' : '#2e5a52'),
      fieldFar: tone(snow ? '#c2d5ec' : '#537c50'),
      fieldMid: tone(snow ? '#abc2e0' : '#426b47'),
      fieldNear: tone(snow ? '#95b0d3' : '#345a40'),
      rowDark: snow ? 'rgba(49,77,120,0.28)' : 'rgba(13,34,23,0.32)',
      rowLight: snow ? 'rgba(255,255,255,0.22)' : 'rgba(170,210,150,0.1)',
      snowLight: tone('#f2f7ff'),
      snowMid: tone('#dbe6f5'),
      snowShade: tone('#b8cce5'),
      pineDark: tone('#1d304d'),
      pineMid: tone('#365273'),
      trunk: tone('#3a2b2a'),
      bareTree: tone('#2a3348'),
      houseWall: tone('#d3c09d'),
      houseShade: tone('#a99577'),
      houseTrim: tone('#f2ebdc'),
      houseRoof: tone('#6a3a40'),
      houseDoor: tone('#3c2a28'),
      windowGlow: '#ffe381',
      windowGlass: '#b4d6ea',
      windowFrame: tone('#f2ebdc'),
      barnRed: tone('#ab3b34'),
      barnShade: tone('#832a2f'),
      barnDoor: tone('#772327'),
      barnRoof: tone('#4b2b35'),
      barnTrim: tone('#f2e8da'),
      siloBody: tone('#b9c5d5'),
      siloLight: tone('#dbe4f0'),
      siloShade: tone('#8998af'),
      siloBand: tone('#6b7b94'),
      metalDark: tone('#2c3b56'),
      metalLight: tone('#cfdbee'),
      fence: tone(snow ? '#8b6f5c' : '#6d533c'),
      road: snow ? tone('#c9d9ec') : tone('#7c6248'),
      grass: snow ? tone('#876d56') : tone('#2d573e'),
      grassLight: snow ? tone('#ab8f6c') : tone('#447a4c'),
      seed: snow ? tone('#d6bd8f') : tone('#e1bf6c')
    };
  }

  function drawHillsAndFields(p, S, pal, t) {
    // Far rolling ridge
    for (let x = 0; x < PIX_W; x += 2) {
      const y = 148 + Math.round(Math.sin(x / 48) * 3 + Math.sin(x / 21 + 1.2) * 1.5);
      pxRect(p, x, y, 2, PIX_HORIZON + 4 - y, pal.farHill);
    }

    // Field bands with dithered seams
    pxRect(p, 0, 158, PIX_W, 30, pal.fieldFar);
    pxRect(p, 0, 188, PIX_W, 30, pal.fieldMid);
    pxRect(p, 0, 218, PIX_W, PIX_H - 218, pal.fieldNear);
    ditherBoundary(p, 188, pal.fieldFar, pal.fieldMid);
    ditherBoundary(p, 218, pal.fieldMid, pal.fieldNear);

    // Plowed rows fan out from a vanishing point on the horizon
    p.save();
    p.strokeStyle = pal.rowDark;
    p.lineWidth = 1;
    for (let bx = -150; bx <= 490; bx += 25) {
      p.beginPath();
      p.moveTo(164, 160);
      p.lineTo(bx, PIX_H);
      p.stroke();
    }
    p.strokeStyle = pal.rowLight;
    [174, 183, 194, 206, 222, 243, 264].forEach((y) => {
      p.beginPath();
      p.moveTo(0, y + 1);
      p.lineTo(PIX_W, y - 1);
      p.stroke();
    });
    p.restore();
  }

  function drawPine(p, x, baseY, h, dark, mid, snow, snowColor, trunk) {
    pxRect(p, x - 2, baseY - 9, 4, 10, trunk);
    for (let tier = 0; tier < 4; tier++) {
      const top = baseY - h + Math.round(tier * h * 0.185);
      const tierH = Math.round(h * 0.34);
      const maxHalf = Math.round(h * 0.19 + tier * h * 0.078);
      for (let dy = 0; dy < tierH; dy += 2) {
        const frac = (dy + 2) / tierH;
        const half = Math.max(1, Math.round(maxHalf * Math.pow(frac, 0.9)));
        pxRect(p, x - half, top + dy, half * 2, 2, dy < 4 ? mid : dark);
      }
      if (snow) {
        const sw = Math.max(3, Math.round(maxHalf * 0.7));
        pxRect(p, x - Math.round(sw / 2), top, sw, 2, snowColor);
        pxRect(p, x - Math.round(sw / 4), top + 2, Math.max(2, Math.round(sw / 2)), 2, snowColor);
      }
    }
  }

  function drawBareTree(p, x, baseY, h, color, snow, snowColor) {
    pxLine(p, x, baseY, x, baseY - h, color, 2);
    pxLine(p, x, baseY - h * 0.44, x - h * 0.28, baseY - h * 0.76, color, 2);
    pxLine(p, x, baseY - h * 0.56, x + h * 0.32, baseY - h * 0.88, color, 2);
    pxLine(p, x - h * 0.16, baseY - h * 0.62, x - h * 0.36, baseY - h * 0.92, color, 1);
    pxLine(p, x + h * 0.16, baseY - h * 0.72, x + h * 0.24, baseY - h * 0.99, color, 1);
    pxLine(p, x - h * 0.24, baseY - h * 0.73, x - h * 0.12, baseY - h * 0.94, color, 1);
    pxLine(p, x + h * 0.28, baseY - h * 0.86, x + h * 0.42, baseY - h * 0.84, color, 1);
    if (snow) {
      pxRect(p, x - 1, baseY - h - 1, 4, 2, snowColor);
      pxRect(p, x - Math.round(h * 0.3), baseY - Math.round(h * 0.78), 3, 2, snowColor);
      pxRect(p, x + Math.round(h * 0.29), baseY - Math.round(h * 0.9), 3, 2, snowColor);
    }
  }

  function drawWindmill(p, S, t, pal) {
    const wx = 170;
    const baseY = 216;
    const topY = 159;
    pxLine(p, wx - 8, baseY, wx - 2, topY, pal.metalDark, 2);
    pxLine(p, wx + 8, baseY, wx + 2, topY, pal.metalDark, 2);
    pxLine(p, wx - 6, baseY - 15, wx + 6, baseY - 15, pal.metalDark, 1);
    pxLine(p, wx - 5, baseY - 30, wx + 5, baseY - 30, pal.metalDark, 1);
    pxLine(p, wx - 5, baseY - 25, wx + 5, baseY - 42, pal.metalDark, 1);
    pxLine(p, wx + 5, baseY - 25, wx - 5, baseY - 42, pal.metalDark, 1);
    pxRect(p, wx - 3, topY - 3, 7, 3, pal.metalDark);

    const rot = t * (0.35 + clamp(S.wind * 0.05, 0, 1.15));
    p.save();
    p.translate(wx, topY - 3);
    p.rotate(rot);
    for (let i = 0; i < 8; i++) {
      p.save();
      p.rotate((i * Math.PI) / 4);
      p.fillStyle = pal.metalLight;
      p.fillRect(-1, -20, 2, 15);
      p.fillStyle = pal.metalDark;
      p.fillRect(-3, -20, 2, 10);
      p.fillRect(1, -14, 2, 6);
      p.restore();
    }
    p.fillStyle = pal.metalLight;
    p.fillRect(-4, -4, 8, 8);
    p.fillStyle = pal.metalDark;
    p.fillRect(-2, -2, 4, 4);
    p.restore();
  }

  function drawLane(p, pal) {
    fillPoly(p, [[244, 220], [266, 220], [314, PIX_H], [198, PIX_H]], pal.road);
    pxLine(p, 250, 224, 228, PIX_H, pal.rowDark, 1);
    pxLine(p, 260, 224, 278, PIX_H, pal.rowDark, 1);
  }

  function drawHouse(p, S, t, pal) {
    const baseY = 218;
    const topY = 188;
    const glowAmt = pal.lampOn;

    // chimney
    pxRect(p, 108, 165, 6, 17, pal.houseRoof);
    pxRect(p, 109, 165, 2, 15, pal.houseShade);
    if (S.snowGround) pxRect(p, 107, 163, 8, 3, pal.snowLight);

    // roof (stepped triangle keeps hard pixel edges)
    for (let y = 167; y < topY; y += 2) {
      const frac = (y - 167) / (topY - 167);
      const half = Math.round(4 + frac * 27);
      pxRect(p, 95 - half, y, half * 2, 2, pal.houseRoof);
      if (S.snowGround && y < topY - 5) {
        const sh = Math.max(2, half - 2);
        pxRect(p, 95 - sh, y, sh * 2, 2, pal.snowLight);
      }
    }
    pxRect(p, 94, 165, 2, 3, pal.houseRoof);

    // body + shading
    pxRect(p, 72, topY - 1, 46, baseY - topY + 1, pal.houseWall);
    pxRect(p, 109, topY - 1, 9, baseY - topY + 1, pal.houseShade);
    pxRect(p, 72, topY - 1, 46, 2, pal.houseTrim);
    pxRect(p, 72, baseY - 2, 46, 2, pal.houseTrim);

    // windows
    [77, 105].forEach((wx) => {
      if (glowAmt) pxBlob(p, wx + 5, 198, 10, 9, 'rgba(255,214,112,0.15)', 2);
      pxRect(p, wx - 1, 193, 12, 11, pal.windowFrame);
      pxRect(p, wx, 194, 10, 9, glowAmt ? pal.windowGlow : pal.windowGlass);
      pxRect(p, wx + 4, 194, 1, 9, pal.windowFrame);
      pxRect(p, wx, 198, 10, 1, pal.windowFrame);
      if (glowAmt) pxRect(p, wx + 1, 195, 3, 2, '#fff4c4');
    });

    // door + step
    pxRect(p, 90, 202, 13, 2, pal.houseTrim);
    pxRect(p, 91, 204, 11, 14, pal.houseDoor);
    pxRect(p, 98, 211, 2, 2, '#ffd66b');
    pxRect(p, 89, 217, 16, 3, pal.houseTrim);

    // snow drift along the foundation
    if (S.snowGround) {
      pxBlob(p, 93, 219, 26, 3, pal.snowMid, 2);
      pxBlob(p, 83, 219, 11, 2, pal.snowLight, 2);
    }

    // chimney smoke
    for (let i = 0; i < 6; i++) {
      const ph = ((t * 0.22 + i / 6) % 1);
      const sx = 111 + ph * 21 + Math.sin(t * 0.8 + i * 1.9 + ph * 4) * 2.2;
      const sy = 163 - ph * 38;
      const size = Math.round(2 + ph * 4);
      pxRect(p, sx, sy, size, size, `rgba(214,224,240,${((1 - ph) * 0.5).toFixed(2)})`);
    }
  }

  function drawSilo(p, S, pal) {
    const x = 191, w = 25, top = 163, base = 220;
    pxBlob(p, x + w / 2, base + 1, 16, 3, 'rgba(6,14,30,0.3)', 2);
    pxRect(p, x + 1, top, w - 2, base - top, pal.siloBody);
    pxRect(p, x + 2, top, 5, base - top, pal.siloLight);
    pxRect(p, x + w - 8, top, 7, base - top, pal.siloShade);
    pxBlob(p, x + w / 2, top, 12, 7, pal.siloBody, 2);
    pxBlob(p, x + w / 2 - 2, top - 1, 6, 5, pal.siloLight, 2);
    if (S.snowGround) {
      pxBlob(p, x + w / 2, top - 4, 10, 4, pal.snowLight, 2);
      pxRect(p, x + 3, top - 2, 4, 2, pal.snowLight);
    }
    [177, 194, 211].forEach((y) => {
      pxRect(p, x + 1, y, w - 2, 2, pal.siloBand);
      pxRect(p, x + 3, y, 4, 1, pal.siloLight);
    });
    // ladder
    pxRect(p, x + 16, top + 8, 1, base - top - 9, pal.siloBand);
    pxRect(p, x + 20, top + 8, 1, base - top - 9, pal.siloBand);
    for (let y = top + 13; y < base - 2; y += 7) pxRect(p, x + 16, y, 5, 1, pal.siloBand);
  }

  function drawBarn(p, S, t, pal) {
    const base = 220;
    pxBlob(p, 256, base + 1, 46, 4, 'rgba(6,14,30,0.32)', 2);

    // wall
    pxRect(p, 222, 187, 64, base - 187, pal.barnRed);
    pxRect(p, 272, 187, 14, base - 187, pal.barnShade);
    pxRect(p, 222, 187, 3, base - 187, pal.barnRed);
    for (let x = 230; x < 272; x += 7) pxRect(p, x, 190, 1, base - 192, 'rgba(56,13,20,0.24)');

    // gambrel roof
    fillPoly(p, [[212, 188], [226, 169], [240, 160], [254, 152], [268, 160], [282, 169], [296, 188]], pal.barnRoof);
    if (S.snowGround) {
      fillPoly(p, [[218, 185], [230, 170], [243, 163], [254, 156], [265, 163], [278, 170], [290, 185]], pal.snowLight);
      pxLine(p, 226, 171, 239, 163, pal.snowShade, 1);
    } else {
      pxLine(p, 254, 153, 293, 187, pal.metalDark, 1);
      pxLine(p, 254, 154, 254, 160, pal.metalDark, 1);
    }
    pxRect(p, 211, 187, 86, 3, pal.barnTrim);
    pxRect(p, 211, 190, 86, 1, 'rgba(18,12,26,0.4)');

    // hayloft window + X
    pxRect(p, 247, 168, 14, 12, pal.barnTrim);
    pxRect(p, 249, 170, 10, 10, pal.barnRoof);
    pxLine(p, 249, 170, 258, 179, pal.barnTrim, 1);
    pxLine(p, 258, 170, 249, 179, pal.barnTrim, 1);

    // double doors with white X braces
    pxRect(p, 239, 193, 29, 27, pal.barnTrim);
    pxRect(p, 241, 195, 25, 25, pal.barnDoor);
    pxLine(p, 252, 195, 253, 219, pal.barnTrim, 1);
    pxLine(p, 242, 196, 264, 218, pal.barnTrim, 1);
    pxLine(p, 264, 196, 242, 218, pal.barnTrim, 1);
    pxRect(p, 239, 193, 29, 2, pal.barnTrim);

    // side windows
    [227, 273].forEach((wx) => {
      if (pal.lampOn) pxBlob(p, wx + 5, 200, 8, 8, 'rgba(255,214,112,0.13)', 2);
      pxRect(p, wx, 194, 11, 12, pal.barnTrim);
      pxRect(p, wx + 1, 195, 9, 10, pal.lampOn ? pal.windowGlow : pal.windowGlass);
      pxRect(p, wx + 5, 195, 1, 10, pal.barnTrim);
      pxRect(p, wx + 1, 199, 9, 1, pal.barnTrim);
    });

    // snow drift at base
    if (S.snowGround) {
      pxBlob(p, 225, 221, 16, 3, pal.snowMid, 2);
      pxBlob(p, 284, 221, 14, 2, pal.snowShade, 2);
    }

    // weather vane
    pxRect(p, 254, 140, 2, 13, pal.metalDark);
    pxLine(p, 246, 143, 264, 143, pal.metalDark, 1);
    pxLine(p, 264, 143, 259, 141, pal.metalDark, 1);
    pxLine(p, 264, 143, 259, 145, pal.metalDark, 1);
    pxLine(p, 250, 146, 259, 146, pal.metalDark, 1);
  }

  function drawFence(p, S, pal) {
    pxLine(p, 0, 230, 130, 227, pal.fence, 2);
    pxLine(p, 0, 236, 130, 233, pal.fence, 2);
    [4, 24, 44, 64, 84, 104, 124].forEach((x) => {
      const top = 221 - Math.round(x * 0.028);
      pxRect(p, x, top, 3, 16, pal.fence);
      pxRect(p, x, top, 1, 16, pal.metalLight);
      if (S.snowGround) pxRect(p, x - 1, top - 2, 5, 2, pal.snowLight);
    });
  }

  function drawForeground(p, S, t, pal) {
    if (S.snowGround) {
      pxBlob(p, 34, 260, 74, 10, pal.snowMid, 2);
      pxBlob(p, 78, 265, 44, 6, pal.snowLight, 2);
      pxBlob(p, 286, 263, 70, 11, pal.snowShade, 2);
      pxBlob(p, 252, 270, 46, 6, pal.snowMid, 2);
      pxBlob(p, 190, 268, 30, 5, pal.snowShade, 2);
    }

    // swaying prairie grass / dry winter stalks
    const windSway = 0.5 + S.wind * 0.075;
    for (let i = 0; i < PIX_GRASS.length; i++) {
      const g = PIX_GRASS[i];
      const baseY = 243 + (i % 4) * 6;
      if (g.x > 140 && g.x < 196 && baseY < 252) continue;
      for (let k = -1; k <= 1; k++) {
        const ox = g.x + k * 3;
        const h = g.h - Math.abs(k) * 2 + 1;
        const sway = Math.round(Math.sin(t * 1.7 + g.ph + k * 0.5) * windSway * 2.2);
        pxLine(p, ox, baseY, ox + sway, baseY - h, k === 0 ? pal.grassLight : pal.grass, 1);
        if (k !== 0) pxRect(p, ox + sway, baseY - h - 1, 2, 2, pal.seed);
      }
      if (S.snowGround) pxBlob(p, g.x, baseY + 1, 6, 2, pal.snowMid, 2);
    }
  }

  function drawFog(p, S, t) {
    for (let i = 0; i < 4; i++) {
      const y = 148 + i * 29 + Math.round(Math.sin(t * 0.25 + i * 1.7) * 4);
      const span = PIX_W + 180;
      const x = ((t * (6 + i * 1.6) + i * 92) % span) - 170;
      pxRect(p, x, y, 168, 7, 'rgba(188,210,235,0.13)');
      pxRect(p, x + 30, y + 3, 96, 5, 'rgba(205,224,244,0.1)');
    }
  }

  function drawRain(p, S, t) {
    p.save();
    p.strokeStyle = 'rgba(176,220,255,0.58)';
    p.lineWidth = 1;
    const count = S.isThunder ? PIX_DROPS.length : Math.round(PIX_DROPS.length * 0.72);
    const slant = 2.2 + S.wind * 0.055;
    for (let i = 0; i < count; i++) {
      const d = PIX_DROPS[i];
      const x = ((d.x + t * (32 + S.wind * 3.8)) % (PIX_W + 30)) - 15;
      const y = ((d.y + t * (165 + d.speed * 60)) % (PIX_H + 30)) - 15;
      p.beginPath();
      p.moveTo(x, y);
      p.lineTo(x - slant, y + d.len);
      p.stroke();
    }
    p.restore();
  }

  function drawSnowfall(p, S, t) {
    const count = S.isSnowFall ? PIX_FLAKES.length : 38;
    for (let i = 0; i < count; i++) {
      const f = PIX_FLAKES[i];
      const x = ((f.x + t * f.drift + Math.sin(t * 0.9 + f.phase) * 8) % (PIX_W + 20)) - 10;
      const y = ((f.y + t * (16 + f.speed * 22)) % (PIX_H + 20)) - 10;
      pxRect(p, x, y, f.size, f.size, f.size === 2 ? 'rgba(255,255,255,0.92)' : 'rgba(226,240,255,0.8)');
    }
  }

  function drawWindStreaks(p, S, t) {
    if (S.wind < 13 || S.isRain || S.isSnowFall || S.isFog || S.isThunder) return;
    p.save();
    p.strokeStyle = 'rgba(255,255,255,0.2)';
    p.lineWidth = 1;
    for (let i = 0; i < 3; i++) {
      const x = ((t * (36 + i * 9) + i * 110) % (PIX_W + 110)) - 100;
      const y = 66 + i * 24;
      p.beginPath();
      p.moveTo(x, y);
      p.bezierCurveTo(x + 16, y - 4, x + 32, y + 4, x + 50, y - 1);
      p.stroke();
      pxRect(p, x + 50, y - 2, 2, 2, 'rgba(255,255,255,0.24)');
    }
    p.restore();
  }

  function drawThunderFlash(p, S, t) {
    const cycle = t % 6.4;
    const idx = Math.floor(t / 6.4);
    let flash = 0;
    if (cycle < 0.07) flash = 1;
    else if (cycle > 0.13 && cycle < 0.19) flash = 0.55;
    if (flash <= 0) return;

    pxRect(p, 0, 0, PIX_W, PIX_H, `rgba(208,228,255,${(0.28 * flash).toFixed(2)})`);
    pxRect(p, 0, PIX_HORIZON, PIX_W, PIX_H - PIX_HORIZON, `rgba(220,235,255,${(0.1 * flash).toFixed(2)})`);

    const r = makeRng(idx * 977 + 41);
    const bx = 160 + Math.floor(r() * 120);
    const topY = 66 + Math.floor(r() * 18);
    const bottomY = 144 + Math.floor(r() * 12);
    p.save();
    p.lineJoin = 'miter';
    p.beginPath();
    p.moveTo(bx, topY);
    let yy = topY, xx = bx;
    while (yy < bottomY) {
      yy += 8 + Math.round(r() * 8);
      xx += (r() < 0.5 ? -1 : 1) * (4 + Math.round(r() * 7));
      p.lineTo(xx, Math.min(yy, bottomY));
    }
    p.strokeStyle = 'rgba(255,244,190,0.28)';
    p.lineWidth = 5;
    p.stroke();
    p.strokeStyle = 'rgba(255,248,206,0.96)';
    p.lineWidth = 2;
    p.stroke();
    p.restore();
    pxBlob(p, xx, bottomY, 12, 3, 'rgba(255,244,190,0.22)', 2);
  }

  function drawPixelScene(ts) {
    const p = getPixelCtx();
    p.setTransform(1, 0, 0, 1, 0, 0);
    p.globalAlpha = 1;
    p.clearRect(0, 0, PIX_W, PIX_H);
    if (!weatherStore || !weatherStore.cur) return;

    const t = ts / 1000;
    const S = getSceneState();
    const pal = buildScenePalette(S);

    drawSky(p, S, pal.sky);
    if (S.phase !== 'day') drawStars(p, S, t);
    if (S.phase === 'night') drawMoon(p, S, t, pal.sky);
    else drawSun(p, S, t);
    drawClouds(p, S, t, pal.cloudBody || '#e9eff8', pal.cloudShade || '#93a8c8', pal.cloudHi || '#ffffff');
    drawBirds(p, S, t);

    drawHillsAndFields(p, S, pal, t);

    // tree line
    drawBareTree(p, 146, 204, 50, pal.bareTree, S.snowGround, pal.snowLight);
    drawBareTree(p, 300, 198, 40, pal.bareTree, S.snowGround, pal.snowLight);
    PIX_PINES.forEach((tree) => {
      drawPine(p, tree.x, tree.base, tree.h, pal.pineDark, pal.pineMid, S.snowGround, pal.snowLight, pal.trunk);
    });

    drawWindmill(p, S, t, pal);
    drawLane(p, pal);
    drawSilo(p, S, pal);
    drawHouse(p, S, t, pal);
    drawBarn(p, S, t, pal);
    drawFence(p, S, pal);
    drawForeground(p, S, t, pal);

    if (S.isFog) drawFog(p, S, t);
    if (S.isRain || S.isThunder) drawRain(p, S, t);
    else if (S.isSnowFall) drawSnowfall(p, S, t);
    else if (S.snowGround && S.cloudiness > 0.6) drawSnowfall(p, S, t);
    drawWindStreaks(p, S, t);
    if (S.isThunder) drawThunderFlash(p, S, t);

    // Blit the low-res scene with hard pixels into the hi-res broadcast canvas.
    ctx.setTransform(VIEW_SCALE, 0, 0, VIEW_SCALE, 0, 0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, VIEW_W, VIEW_H);
    ctx.drawImage(pixelCanvas, 0, 0, PIX_W, PIX_H, 0, 0, VIEW_W, VIEW_H);
    ctx.imageSmoothingEnabled = true;
  }

  function renderLoop(ts) {
    if (!stageReady) setupCanvas();
    if (currentStageMode === 'radar') drawRadar(ts);
    else drawPixelScene(ts);
    requestAnimationFrame(renderLoop);
  }

  /* ============================================================
     CLOCK + TICKER
     ============================================================ */
  function updateClock() {
    const now = new Date();
    const d = getTZParts(now, { weekday: 'short', month: 'short', day: 'numeric' });
    $('tele-date').textContent = `${d.weekday.toUpperCase()} • ${d.month.toUpperCase()} ${d.day}`;
    const t = getTZParts(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    $('tele-clock').textContent = `${t.hour}:${t.minute}:${t.second} ${t.dayPeriod}`;
  }

  const tickerTextEl = $('ticker-text');

  function setTickerText(text) {
    currentTickerText = text || '';
    tickerTextEl.textContent = currentTickerText;
    tickerWidth = tickerTextEl.scrollWidth;
    const vp = tickerTextEl.parentElement;
    if (reduceMotionQuery.matches) {
      tickerPos = 14;
    } else {
      tickerPos = (vp ? vp.clientWidth : 600) + 12;
    }
    tickerTextEl.style.transform = `translate3d(${tickerPos}px, -50%, 0)`;
  }

  function animateTicker(ts) {
    if (!lastTickerTs) lastTickerTs = ts;
    const dt = Math.min(0.06, (ts - lastTickerTs) / 1000);
    lastTickerTs = ts;
    if (!reduceMotionQuery.matches) {
      const vp = tickerTextEl.parentElement;
      tickerPos -= 76 * dt;
      if (tickerPos < -tickerWidth - 24) tickerPos = (vp ? vp.clientWidth : 600) + 12;
      tickerTextEl.style.transform = `translate3d(${tickerPos}px, -50%, 0)`;
    }
    requestAnimationFrame(animateTicker);
  }

  /* ============================================================
     NARRATED RECAP
     ============================================================ */
  function loadVoices() {
    if ('speechSynthesis' in window) availableVoices = window.speechSynthesis.getVoices();
  }

  function recapLater(fn, ms, session) {
    const id = setTimeout(() => {
      recapTimers.delete(id);
      if (isRecapActive && session === recapSession) fn();
    }, ms);
    recapTimers.add(id);
    return id;
  }

  function speakAndFollowUp(text, onComplete, session) {
    let done = false;
    let started = false;
    let hardId = null;
    let readingId = null;
    let watchdogId = null;
    const readingMs = clamp(text.length * 24, 6000, 11000);

    const clearTimers = () => {
      [hardId, readingId, watchdogId].forEach((id) => {
        if (id) { clearTimeout(id); recapTimers.delete(id); }
      });
    };
    const finishOnce = () => {
      if (done) return;
      done = true;
      clearTimers();
      recapLater(onComplete, 1300, session);
    };
    const useReadingFallback = () => {
      if (!done && !readingId) readingId = recapLater(finishOnce, readingMs, session);
    };

    // If speech never starts (no voice, muted device, headless browser), advance on a reading timer.
    watchdogId = recapLater(() => { if (!started) useReadingFallback(); }, 2200, session);
    hardId = recapLater(finishOnce, Math.max(14000, text.length * 105), session);

    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      useReadingFallback();
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.pitch = 0.72;
      utterance.rate = 0.92;
      if (!availableVoices.length) loadVoices();
      const deepVoice = availableVoices.find((v) => v.lang && v.lang.startsWith('en') && /\(Daniel\)|\(David\)|\(Alex\)|Male|Natural/i.test(v.name)) ||
        availableVoices.find((v) => v.lang && v.lang.startsWith('en'));
      if (deepVoice) utterance.voice = deepVoice;
      utterance.onstart = () => {
        started = true;
        if (readingId) { clearTimeout(readingId); recapTimers.delete(readingId); readingId = null; }
      };
      utterance.onend = finishOnce;
      utterance.onerror = () => {
        if (started) finishOnce();
        else useReadingFallback();
      };
      window.speechSynthesis.speak(utterance);
    } catch (err) {
      useReadingFallback();
    }
  }

  function setRecapDots(index) {
    document.querySelectorAll('#recap-dots i').forEach((dot, i) => dot.classList.toggle('active', i === index));
  }

  function triggerRecap() {
    if (isRecapActive || !weatherStore || !weatherStore.cur) return;
    isRecapActive = true;
    recapSession++;
    const session = recapSession;
    recapTimers.forEach((id) => clearTimeout(id));
    recapTimers.clear();

    const modal = $('recap-modal');
    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    $('recap-btn').setAttribute('aria-expanded', 'true');

    const cur = weatherStore.cur;
    const fcast = weatherStore.fcast || { list: [] };
    const locName = getLocName();
    const main = getMain(cur);
    const desc = getDescription(cur);
    const cond = conditionLabel(main, desc);
    const temp = Math.round(cur.main.temp);
    const feels = Math.round(cur.main.feels_like);
    const hum = cur.main.humidity;
    const windDeg = cur.wind && cur.wind.deg != null ? cur.wind.deg : 0;
    const windSpeed = Math.round((cur.wind && cur.wind.speed) || 0);
    const windDir = compassFromDeg(windDeg);
    const visM = cur.visibility;
    const visText = visM == null ? '--' : (visM / 1609.344 >= 9.95 ? '10' : (visM / 1609.344).toFixed(1));
    const aqiLevel = airStore && airStore.list && airStore.list[0] && airStore.list[0].main ? airStore.list[0].main.aqi : null;
    const aqiInfo = getAqiInfo(aqiLevel);
    const sunrise = cur.sys && cur.sys.sunrise ? cur.sys.sunrise : null;
    const sunset = cur.sys && cur.sys.sunset ? cur.sys.sunset : null;
    const pressureIn = (cur.main.pressure * 0.02953).toFixed(2);
    const days = forecastDays.slice(0, 3);
    const radar = radarModel || { region: 'QUIET', motion: 'LIGHT & VARIABLE', nearText: 'DRY' };
    const isNightNow = sunrise && sunset ? (Date.now() / 1000 < sunrise || Date.now() / 1000 > sunset) : false;

    const slides = [];

    // Slide 1: right now
    slides.push({
      kicker: 'SEGMENT 1 OF 4',
      title: 'RIGHT NOW',
      html: `<div class="recap-hero">
          <div class="recap-big-icon">${weatherIcon(main, desc, isNightNow)}</div>
          <div class="recap-hero-copy">
            <div class="recap-big">${temp}°F</div>
            <div class="recap-cond">${cond}</div>
          </div>
        </div>
        <div class="recap-facts">
          <span class="recap-fact"><span>FEELS LIKE</span><b>${feels}°F</b></span>
          <span class="recap-fact"><span>HUMIDITY</span><b>${hum}%</b></span>
          <span class="recap-fact"><span>WIND</span><b>${windDir} ${windSpeed} MPH</b></span>
          <span class="recap-fact"><span>VISIBILITY</span><b>${visText} MI</b></span>
          <span class="recap-fact gold"><span>AIR QUALITY</span><b>${aqiInfo ? aqiInfo.label : 'N/A'}</b></span>
        </div>`,
      speech: `Welcome to your Channel 7 weather recap. Right now in ${locName}, it is ${temp} degrees with ${cond.toLowerCase()}. It feels like ${feels}. Humidity is ${hum} percent, and winds are ${windDir} at ${windSpeed} miles per hour. Air quality is ${aqiInfo ? aqiInfo.label.toLowerCase() : 'not available'}${aqiInfo && aqiInfo.label === 'MODERATE' ? ', so take it easy outdoors' : ''}.`
    });

    // Slide 2: 3-day outlook
    const dayCards = days.map((d, i) => `
      <div class="recap-day${i === 0 ? ' today' : ''}">
        <div class="rd-day">${d.dayLabel}</div>
        <div class="rd-date">${d.dateLabel}</div>
        <div class="rd-icon">${weatherIcon(d.main, d.desc, false)}</div>
        <div class="rd-temps"><span>${d.high}°</span><span class="lo">${d.low}°</span></div>
        <div class="rd-cond">${d.cond}</div>
        <div class="rd-pop">${d.pop}% CHANCE OF PRECIP</div>
      </div>`).join('');
    const daySpeech = days.map((d, i) => {
      const lead = i === 0 ? 'Today' : `On ${d.dayLabel.toLowerCase().replace(/^./, (c) => c.toUpperCase())}`;
      return `${lead}: ${d.cond.toLowerCase()}, high ${d.high}, low ${d.low}, with a ${d.pop} percent chance of precipitation`;
    }).join('. ');
    slides.push({
      kicker: 'SEGMENT 2 OF 4',
      title: '3-DAY OUTLOOK',
      html: `<div class="recap-days">${dayCards || '<div class="recap-note">FORECAST DATA IS NOT AVAILABLE RIGHT NOW.</div>'}</div>`,
      speech: days.length ? `Here is your three day outlook. ${daySpeech}.` : 'The extended forecast is not available right now. Please check back shortly.'
    });

    // Slide 3: across the valley
    const cityDefs = RADAR_CITIES.filter((c) => ['SPRINGFIELD', 'DECATUR', 'PEORIA', 'BLOOMINGTON', 'CHAMPAIGN', 'ST. LOUIS'].includes(c.name));
    const cityCards = cityDefs.map((c) => `<div class="recap-city${c.primary ? ' home' : ''}"><span>${c.name}${c.primary ? ' • HOME' : ''}</span><b>${temp + c.off}°</b></div>`).join('');
    const radarNote = `RADAR: ${radar.region} ECHOES • MOTION ${radar.motion}${radar.nearText && radar.nearText !== 'DRY' ? ` • ${radar.nearText} NEAR SPRINGFIELD` : ''} • SIMULATED COMPOSITE`;
    const radarSpeech = radar.region === 'QUIET'
      ? 'Our regional radar is quiet right now.'
      : `Our regional radar shows ${radar.region.toLowerCase()} echoes, moving ${compassFromDeg(windDeg)} to ${compassFromDeg(windDeg + 180)}. ${radar.nearText !== 'DRY' ? 'Precipitation is reaching the Springfield area.' : 'The Springfield area is dry for now.'}`;
    slides.push({
      kicker: 'SEGMENT 3 OF 4',
      title: 'ACROSS THE VALLEY',
      html: `<div class="recap-city-grid">${cityCards}</div><div class="recap-note">${radarNote}</div>`,
      speech: `Checking conditions across the valley. ${cityDefs.map((c) => `${c.name === 'ST. LOUIS' ? 'Saint Louis' : c.name.replace(/^./, (ch) => ch.toUpperCase())} is at ${temp + c.off} degrees`).join(', ')}. ${radarSpeech}`
    });

    // Slide 4: sun, sky, and sign-off
    const dayLen = sunrise && sunset ? Math.max(1, sunset - sunrise) : null;
    slides.push({
      kicker: 'SEGMENT 4 OF 4',
      title: 'SUN & SKY',
      html: `<div class="recap-facts">
          <span class="recap-fact gold"><span>SUNRISE</span><b>${timeLabel(sunrise)}</b></span>
          <span class="recap-fact"><span>SUNSET</span><b>${timeLabel(sunset)}</b></span>
          <span class="recap-fact"><span>DAYLIGHT</span><b>${dayLen ? durationLabel(dayLen / 60) : '--'}</b></span>
          <span class="recap-fact"><span>BAROMETER</span><b>${pressureIn} IN</b></span>
          <span class="recap-fact"><span>AIR QUALITY</span><b>${aqiInfo ? aqiInfo.label : 'N/A'}</b></span>
        </div>
        <div class="recap-thanks">THANK YOU FOR WATCHING CHANNEL 7</div>`,
      speech: `Sunrise is at ${timeLabel(sunrise)}, and sunset is at ${timeLabel(sunset)}${dayLen ? `, giving us ${durationLabel(dayLen / 60).toLowerCase()} of daylight` : ''}. The barometer is ${pressureIn} inches. That concludes this edition of your local weather recap. Stay tuned to Channel 7 for continuous regional weather updates.`
    });

    const titleEl = $('recap-title');
    const bodyEl = $('recap-body');
    const kickerEl = $('recap-kicker');

    function showSlide(index) {
      if (!isRecapActive || session !== recapSession) return;
      if (index >= slides.length) { finishRecap(); return; }
      const slide = slides[index];
      kickerEl.textContent = slide.kicker;
      titleEl.textContent = slide.title;
      bodyEl.innerHTML = slide.html;
      setRecapDots(index);
      speakAndFollowUp(slide.speech, () => showSlide(index + 1), session);
    }

    setRecapDots(0);
    showSlide(0);
    // Focus after the fade-in starts, otherwise visibility:hidden blocks focus.
    recapLater(() => { const closeBtn = $('recap-close'); if (closeBtn) closeBtn.focus({ preventScroll: true }); }, 380, session);
  }

  function finishRecap() {
    if (!isRecapActive) return;
    isRecapActive = false;
    recapSession++;
    recapTimers.forEach((id) => clearTimeout(id));
    recapTimers.clear();
    const modal = $('recap-modal');
    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
    $('recap-btn').setAttribute('aria-expanded', 'false');
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    lastStageSwitch = Date.now();
    updateCycleUI();
    const recapBtn = $('recap-btn');
    if (recapBtn) recapBtn.focus({ preventScroll: true });
  }

  /* ============================================================
     INTRO + INIT
     ============================================================ */
  function dismissIntro() {
    if (introDismissed) return;
    introDismissed = true;
    $('intro-modal').classList.add('hidden');
    lastStageSwitch = Date.now();
    updateCycleUI();
  }

  function init() {
    fitScreen();
    setupCanvas();
    loadVoices();
    if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = loadVoices;

    // Show realistic sample content immediately; the live fetch replaces it when it resolves.
    const sample = buildSampleData();
    weatherStore = { cur: sample.cur, fcast: sample.fcast };
    airStore = sample.air;
    demoMode = true;
    renderAll();

    $('start-btn').addEventListener('click', dismissIntro);
    $('recap-btn').addEventListener('click', triggerRecap);
    $('recap-close').addEventListener('click', finishRecap);
    document.querySelectorAll('.stage-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchStage(tab.dataset.mode));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isRecapActive) finishRecap();
    });
    window.addEventListener('resize', fitScreen);
    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => { fitScreen(); setupCanvas(); });
      ro.observe($('tv-wrap'));
    }
    if (reduceMotionQuery.addEventListener) {
      reduceMotionQuery.addEventListener('change', () => setTickerText(currentTickerText));
    }

    updateClock();
    setInterval(updateClock, 1000);
    setInterval(tickCycle, 250);

    requestAnimationFrame(() => {
      fitScreen();
      setupCanvas();
      setTickerText(currentTickerText);
      requestAnimationFrame(renderLoop);
      requestAnimationFrame(animateTicker);
    });

    fetchWeatherData();
    setInterval(fetchWeatherData, WS_CONFIG.refreshMs);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }


})();
