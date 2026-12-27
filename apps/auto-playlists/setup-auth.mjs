import { randomBytes } from "node:crypto";
import { lstat, readFile, rename, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { argon2id, hash } from "argon2";
import { parse } from "dotenv";

async function setup() {
  if (!process.stdin.isTTY) throw new Error("Запустите команду в интерактивном терминале.");
  let raw = "";
  try {
    const stat = await lstat(".env");
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Ожидается обычный файл .env.");
    raw = await readFile(".env", "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let hidden = false;
  const output = new Writable({
    write(chunk, _, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  try {
    const login = (await rl.question("Логин [admin]: ")).trim() || "admin";
    if (!/^[\p{L}\p{N}_.@-]{1,128}$/u.test(login)) throw new Error("Используйте буквы, цифры и символы _.@-");
    hidden = true;
    process.stdout.write("Пароль (от 12 символов, ввод скрыт): ");
    const password = await rl.question("");
    process.stdout.write("\nПовторите пароль: ");
    const confirmation = await rl.question("");
    process.stdout.write("\n");
    if (password !== confirmation || password.trim().length < 12 || password.length > 1024) {
      throw new Error("Пароли должны совпадать и содержать от 12 до 1024 символов.");
    }
    const config = {
      MUSTASH_AUTH_ENABLED: "true",
      MUSTASH_AUTH_LOGIN: login,
      MUSTASH_AUTH_PASSWORD_HASH: await hash(password, { type: argon2id }),
      MUSTASH_SESSION_SECRET: randomBytes(32).toString("hex"),
    };
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const lines = raw.split(/\r?\n/).filter(line => {
      const key = /^\s*(?:export\s+)?(MUSTASH_\w+)\s*[=:]/.exec(line)?.[1];
      return !Object.hasOwn(config, key);
    });
    const block = Object.entries(config).map(([key, value]) => key + "='" + value + "'").join(eol);
    const next = [lines.join(eol).trimEnd(), block, ""].join(eol);
    const parsed = parse(next);
    if (Object.entries(config).some(([key, value]) => parsed[key] !== value)) throw new Error("Проверьте синтаксис .env.");
    const file = ".env." + randomBytes(8).toString("hex") + ".tmp";
    await writeFile(file, next, { flag: "wx", mode: 0o600 });
    await rename(file, ".env");
    console.log("Вход настроен. Перезапустите бэкенд для применения изменений.");
  } finally {
    rl.close();
  }
}

setup().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
