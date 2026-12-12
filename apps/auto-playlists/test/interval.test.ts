import { describe, expect, it } from "vitest";
import { parseInterval, readInterval } from "../../web/src/interval.js";
import { change, changeInterval, changes, command, discard, errors, intervalDrafts, invalidInterval } from "../../web/src/model.js";

describe("Интервалы в настройках", () => {
  it.each([
    [0, "0", "seconds"], [500, "0,5", "seconds"], [1001, "1,001", "seconds"],
    [90_000, "90", "seconds"], [600_000, "10", "minutes"], [10_800_000, "3", "hours"],
    [2_147_483_647, "2147483,647", "seconds"],
  ] as const)("сохраняет %i мс без округления", (ms, amount, unit) => {
    const draft = readInterval(String(ms));
    expect(draft).toEqual({ amount, unit });
    expect(parseInterval(draft, 0)).toEqual({ ms });
  });

  it("пересчитывает дроби с точкой или запятой до целых миллисекунд", () => {
    expect(parseInterval({ amount: "1.5", unit: "hours" }, 5000)).toEqual({ ms: 5_400_000 });
    expect(parseInterval({ amount: ",5", unit: "minutes" }, 0)).toEqual({ ms: 30_000 });
    expect(parseInterval({ amount: "0,0000100", unit: "hours" }, 0)).toEqual({ ms: 36 });
    expect(parseInterval({ amount: "0.0001", unit: "minutes" }, 0)).toEqual({ ms: 6 });
  });

  it.each(["", "-1", "3,4.5", "0.0001", "2e3", "2147483,648"])("отклоняет ввод «%s» в секундах", amount => {
    expect(parseInterval({ amount, unit: "seconds" }, 0).error).toBeTruthy();
  });

  it("блокирует сохранение до исправления, сбрасывает черновик при возврате к ENV и отмене", async () => {
    const key = "POLL_INTERVAL_MS";
    changeInterval(key, { amount: "0,4", unit: "seconds" }, 500);
    expect(errors.value[key]).toContain("0,5");
    expect(invalidInterval.value).toBe(true);
    expect(await command("save")).toBe(false);
    changeInterval(key, { amount: "0,4", unit: "minutes" }, 500);
    expect(changes.value[key]).toBe("24000");
    expect(errors.value[key]).toBeUndefined();
    expect(invalidInterval.value).toBe(false);
    change(key, null);
    expect(intervalDrafts.value[key]).toBeUndefined();
    expect(changes.value[key]).toBeNull();
    changeInterval(key, { amount: "", unit: "minutes" }, 500);
    discard();
    expect(invalidInterval.value).toBe(false);
    expect(intervalDrafts.value).toEqual({});
    expect(changes.value).toEqual({});
  });
});
