import { Global, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";
import { LocalDiskStorage } from "./local.storage";
import { OBJECT_STORAGE } from "./object-storage";
import { S3Storage } from "./s3.storage";

@Global()
@Module({
  providers: [
    {
      provide: OBJECT_STORAGE,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => (cfg.STORAGE_DRIVER === "local" ? new LocalDiskStorage(cfg) : new S3Storage(cfg)),
    },
  ],
  exports: [OBJECT_STORAGE],
})
export class StorageModule {}
