// current weather from open-meteo, wttr.in as backup (both free, no key). only the city's coords go out, nothing about the user.
// cached per city for 30 min, and if it's slow or down we just skip it.

export type Weather = { city: string; temp_c: number; kind: "rain" | "hot" | "cold" | "pleasant"; label: string };

const TTL = 30 * 60 * 1000;
const FAIL_TTL = 2 * 60 * 1000; // don't sit on a failure for half an hour
export let lastWeatherError: string | null = null;
const cache = new Map<string, { at: number; w: Weather | null }>();

const off = () => process.env.WEATHER === "off" || !!process.env.NODE_TEST_CONTEXT;

// wmo codes: 51-67 drizzle/rain, 80-82 showers, 95-99 thunderstorm
const isRain = (code: number, precip: number) => precip > 0.2 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;

export function kindOf(temp: number, rain: boolean): Weather["kind"] {
  if (rain) return "rain";
  if (temp >= 33) return "hot";
  if (temp <= 18) return "cold";
  return "pleasant";
}

export const classify = (temp: number, code: number, precip: number) => kindOf(temp, isRain(code, precip));

const LABEL = { rain: "raining", hot: "hot", cold: "chilly", pleasant: "pleasant" } as const;

type Reading = { temp: number; rain: boolean };

async function openMeteo(lat: number, lng: number): Promise<Reading> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&current=temperature_2m,precipitation,weather_code`;
  const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`open-meteo ${r.status}: ${(await r.text()).slice(0, 120)}`);
  const c = ((await r.json()) as any).current;
  if (!c || typeof c.temperature_2m !== "number") throw new Error("open-meteo: no current weather");
  return { temp: c.temperature_2m, rain: isRain(c.weather_code ?? 0, c.precipitation ?? 0) };
}

// wwo codes for rain/drizzle/showers/thunder. not 176 "patchy rain nearby", that shows up on dry days
const WWO_RAIN = new Set([200, 263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 353, 356, 359, 386, 389]);

// backup: render's free tier shares ips, so open-meteo's daily limit can be gone before we even ask
async function wttr(lat: number, lng: number): Promise<Reading> {
  const r = await fetch(`https://wttr.in/${lat.toFixed(2)},${lng.toFixed(2)}?format=j1`, { signal: AbortSignal.timeout(5000), headers: { "user-agent": "curl/8" } });
  if (!r.ok) throw new Error(`wttr ${r.status}`);
  const c = ((await r.json()) as any).current_condition?.[0];
  const temp = Number(c?.temp_C);
  if (!c || Number.isNaN(temp)) throw new Error("wttr: no current weather");
  return { temp, rain: WWO_RAIN.has(Number(c.weatherCode)) || Number(c.precipMM) > 0.2 };
}

export async function getWeather(city: string, lat: number, lng: number): Promise<Weather | null> {
  if (off()) return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < (hit.w ? TTL : FAIL_TTL)) return hit.w;
  let w: Weather | null = null;
  const errors: string[] = [];
  for (const source of [openMeteo, wttr]) {
    try {
      const { temp, rain } = await source(lat, lng);
      const kind = kindOf(temp, rain);
      w = { city, temp_c: Math.round(temp), kind, label: LABEL[kind] };
      break;
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  lastWeatherError = w ? null : errors.join(" | ");
  if (!w) console.warn(`weather: ${lastWeatherError}`);
  cache.set(city, { at: Date.now(), w });
  return w;
}

// dish words that actually exist in the menus
export const WEATHER_HINT: Record<Weather["kind"], string> = {
  rain: "it's raining, so hot comfort food fits: vada pav, pav bhaji, medu vada, khichdi",
  hot: "it's hot, so light or cool food fits: salads, fruit custard, rasmalai, lemon rice",
  cold: "it's chilly, so warm food fits: dal makhani, khichdi, biryani",
  pleasant: "",
};

export const WEATHER_CHIPS: Record<Weather["kind"], string[]> = {
  rain: ["Something hot for the rain, like vada pav", "Pav bhaji, it's raining"],
  hot: ["Something light and cool, it's hot out", "A cold dessert like rasmalai"],
  cold: ["Something warm, like dal makhani", "Hot khichdi, mild"],
  pleasant: [],
};
