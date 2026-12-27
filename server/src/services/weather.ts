// current weather from open-meteo (free, no key). only the city's coords go out, nothing about the user.
// cached per city for 30 min, and if it's slow or down we just skip it.

export type Weather = { city: string; temp_c: number; kind: "rain" | "hot" | "cold" | "pleasant"; label: string };

const TTL = 30 * 60 * 1000;
const FAIL_TTL = 2 * 60 * 1000; // don't sit on a failure for half an hour
export let lastWeatherError: string | null = null;
const cache = new Map<string, { at: number; w: Weather | null }>();

const off = () => process.env.WEATHER === "off" || !!process.env.NODE_TEST_CONTEXT;

// wmo codes: 51-67 drizzle/rain, 80-82 showers, 95-99 thunderstorm
const isRain = (code: number, precip: number) => precip > 0.2 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;

export function classify(temp: number, code: number, precip: number): Weather["kind"] {
  if (isRain(code, precip)) return "rain";
  if (temp >= 33) return "hot";
  if (temp <= 18) return "cold";
  return "pleasant";
}

const LABEL = { rain: "raining", hot: "hot", cold: "chilly", pleasant: "pleasant" } as const;

export async function getWeather(city: string, lat: number, lng: number): Promise<Weather | null> {
  if (off()) return null;
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < (hit.w ? TTL : FAIL_TTL)) return hit.w;
  let w: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&current=temperature_2m,precipitation,weather_code`;
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (r.ok) {
      const c = ((await r.json()) as any).current;
      if (c && typeof c.temperature_2m === "number") {
        const kind = classify(c.temperature_2m, c.weather_code ?? 0, c.precipitation ?? 0);
        w = { city, temp_c: Math.round(c.temperature_2m), kind, label: LABEL[kind] };
      }
    }
    else lastWeatherError = `open-meteo ${r.status}: ${(await r.text()).slice(0, 120)}`;
  } catch (e) {
    // no weather, no problem
    lastWeatherError = (e as Error).message;
  }
  if (w) lastWeatherError = null;
  else if (lastWeatherError) console.warn(`weather: ${lastWeatherError}`);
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
