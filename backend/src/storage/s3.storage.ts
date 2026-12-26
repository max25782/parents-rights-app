import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  PutObjectTaggingCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config";
import type { ObjectStorage, RetentionTag, UploadPost } from "./object-storage";

const taggingXml = (retention: RetentionTag) =>
  `<Tagging><TagSet><Tag><Key>retention</Key><Value>${retention}</Value></Tag></TagSet></Tagging>`;

@Injectable()
export class S3Storage implements ObjectStorage {
  private readonly s3: S3Client;
  private readonly bucket: string;
  private readonly kmsKeyId?: string;

  constructor(@Inject(APP_CONFIG) cfg: AppConfig) {
    this.s3 = new S3Client({ region: cfg.AWS_REGION });
    this.bucket = cfg.S3_BUCKET_DOCS;
    this.kmsKeyId = cfg.S3_KMS_KEY_ID;
  }

  /**
   * Presigned POST: браузер грузит файл прямо в S3, а политика ограничивает размер,
   * тип, шифрование и тег срока хранения. Подменить их на стороне клиента нельзя.
   */
  async createUploadPost(key: string, opts: { mime: string; maxBytes: number; retention: RetentionTag }): Promise<UploadPost> {
    const tagging = taggingXml(opts.retention);
    const fields: Record<string, string> = {
      "Content-Type": opts.mime,
      "x-amz-tagging": tagging,
      "x-amz-server-side-encryption": "aws:kms",
    };
    const conditions: (["eq", string, string] | ["content-length-range", number, number])[] = [
      ["content-length-range", 1, opts.maxBytes],
      ["eq", "$Content-Type", opts.mime],
      ["eq", "$x-amz-tagging", tagging],
      ["eq", "$x-amz-server-side-encryption", "aws:kms"],
    ];
    if (this.kmsKeyId) {
      fields["x-amz-server-side-encryption-aws-kms-key-id"] = this.kmsKeyId;
      conditions.push(["eq", "$x-amz-server-side-encryption-aws-kms-key-id", this.kmsKeyId]);
    }
    return createPresignedPost(this.s3, { Bucket: this.bucket, Key: key, Fields: fields, Conditions: conditions, Expires: 300 });
  }

  async write(key: string, body: Buffer): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ServerSideEncryption: "aws:kms",
        ...(this.kmsKeyId ? { SSEKMSKeyId: this.kmsKeyId } : {}),
      }),
    );
  }

  async head(key: string) {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: r.ContentLength ?? 0 };
    } catch (e: unknown) {
      const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (status === 404) return null;
      throw e;
    }
  }

  async read(key: string): Promise<Buffer> {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!r.Body) throw new Error("пустой объект");
    return Buffer.from(await r.Body.transformToByteArray());
  }

  createDownloadUrl(key: string, ttlSeconds: number) {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: ttlSeconds });
  }

  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })); // удаление отсутствующего ключа не ошибка
  }

  async setRetentionTag(key: string, retention: RetentionTag) {
    await this.s3.send(
      new PutObjectTaggingCommand({ Bucket: this.bucket, Key: key, Tagging: { TagSet: [{ Key: "retention", Value: retention }] } }),
    );
  }
}
