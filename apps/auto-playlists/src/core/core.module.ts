import { Module } from "@nestjs/common";
import { loadConfig } from "./config.js";
import { currentRun } from "./run.js";
import { logger } from "./logger.js";
import { APP_CONFIG, APP_LOCALE, APP_LOGGER, FETCH_IMPL } from "./nest.tokens.js";

@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => currentRun()?.config ?? loadConfig(),
    },
    {
      provide: APP_LOGGER,
      useFactory: () => currentRun()?.log ?? logger,
    },
    {
      provide: APP_LOCALE,
      useFactory: () => (currentRun()?.config ?? loadConfig()).appLocale,
    },
    {
      provide: FETCH_IMPL,
      useFactory: () => currentRun()?.fetch ?? fetch,
    },
  ],
  exports: [APP_CONFIG, APP_LOGGER, APP_LOCALE, FETCH_IMPL],
})
export class CoreModule {}
