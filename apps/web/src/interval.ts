const factors = { seconds: 1000, minutes: 60_000, hours: 3_600_000 };
export type Interval = { amount: string; unit: keyof typeof factors };

export function readInterval(raw: string): Interval {
  const ms = Number(raw);
  if (!raw.trim() || !Number.isSafeInteger(ms) || ms < 0) return { amount: "", unit: "seconds" };
  const unit = ms && ms % factors.hours === 0 ? "hours"
    : ms && ms % factors.minutes === 0 ? "minutes" : "seconds";
  return { amount: String(ms / factors[unit]).replace(".", ","), unit };
}

export function parseInterval({ amount, unit }: Interval, minimum: number): { ms?: number; error?: string } {
  const text = amount.trim().replace(",", ".");
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return { error: "Введите неотрицательное число" };

  // Считаем дробную часть отдельно, чтобы 1,001 с точно давали 1001 мс.
  const [whole, fraction = ""] = text.split(".");
  const digits = fraction.replace(/0+$/, "");
  const factor = factors[unit];
  const remainder = Number(digits) * factor / 10 ** digits.length;
  if (digits.length > 5 || !Number.isInteger(remainder)) {
    return { error: "Укажите время с точностью до целой миллисекунды" };
  }
  const ms = Number(whole) * factor + remainder;
  if (ms > 2_147_483_647) return { error: "Максимум 2 147 483 647 мс" };
  if (ms < minimum) return { ms, error: "Минимум " + (minimum / 1000).toLocaleString("ru-RU") + " с" };
  return { ms };
}
