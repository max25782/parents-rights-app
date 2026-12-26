import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

/** Куда складываем оригиналы страниц (публичный контент, не данные родителей). */
export interface BlobStore {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export class LocalBlobStore implements BlobStore {
  constructor(private dir: string) {}

  async put(key: string, data: Buffer) {
    const file = path.join(this.dir, key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }

  async get(key: string) {
    return readFile(path.join(this.dir, key));
  }
}

export class S3BlobStore implements BlobStore {
  constructor(
    private bucket: string,
    private client = new S3Client({}),
  ) {}

  async put(key: string, data: Buffer, contentType: string) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        ServerSideEncryption: "aws:kms",
      }),
    );
  }

  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }
}

export function createBlobStore(): BlobStore {
  const bucket = process.env.KB_RAW_BUCKET;
  return bucket ? new S3BlobStore(bucket) : new LocalBlobStore(process.env.KB_RAW_DIR ?? "./data/raw");
}
