/**
 * CloudFlare R2 Storage Service
 *
 * S3 호환 API를 사용하는 CloudFlare R2 오브젝트 스토리지 클라이언트.
 * 다중 인스턴스 환경에서 파일 공유를 위해 로컬 파일시스템 대신 사용.
 */

import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { AppError } from '@withwiz/toolkit/core/error/app-error';
import { getStorageConfig } from '@withwiz/toolkit/core/storage/config';
import type { ResolvedStorageConfig } from '@withwiz/toolkit/core/storage/config';
import { nodeToWebStream } from '@withwiz/toolkit/core/storage/node-web-stream';
import type { Readable } from 'node:stream';

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicUrl?: string; // 커스텀 도메인 또는 R2 퍼블릭 URL
}

interface UploadResult {
  key: string;
  url: string;
  size: number;
}

let r2Client: S3Client | null = null;
let r2Config: R2Config | null = null;

function getConfig(): R2Config | null {
  if (r2Config) return r2Config;

  let storageConfig: ResolvedStorageConfig;
  try {
    storageConfig = getStorageConfig();
  } catch {
    return null; // Storage not initialized = R2 disabled
  }

  r2Config = {
    accountId: storageConfig.accountId,
    accessKeyId: storageConfig.accessKeyId,
    secretAccessKey: storageConfig.secretAccessKey,
    bucketName: storageConfig.bucketName,
    publicUrl: storageConfig.publicUrl,
  };
  return r2Config;
}

function getClient(): S3Client | null {
  const config = getConfig();
  if (!config) return null;

  if (!r2Client) {
    r2Client = new S3Client({
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  return r2Client;
}

/**
 * R2가 활성화되어 있는지 확인
 */
export function isR2Enabled(): boolean {
  return getConfig() !== null;
}

/**
 * 모듈 레벨 캐시를 초기화합니다. (테스트용)
 */
export function resetR2(): void {
  r2Client = null;
  r2Config = null;
}

/**
 * R2에 파일 업로드
 */
export async function uploadToR2(
  key: string,
  body: Buffer,
  contentType: string
): Promise<UploadResult> {
  const client = getClient();
  const config = getConfig();

  if (!client || !config) {
    throw AppError.serviceUnavailable('R2 storage is not configured');
  }

  await client.send(
    new PutObjectCommand({
      Bucket: config.bucketName,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );

  const url = config.publicUrl
    ? `${config.publicUrl.replace(/\/$/, '')}/${key}`
    : `https://${config.bucketName}.${config.accountId}.r2.cloudflarestorage.com/${key}`;

  return {
    key,
    url,
    size: body.length,
  };
}

/**
 * R2에서 파일 삭제
 */
export async function deleteFromR2(key: string): Promise<void> {
  const client = getClient();
  const config = getConfig();

  if (!client || !config) {
    throw AppError.serviceUnavailable('R2 storage is not configured');
  }

  await client.send(
    new DeleteObjectCommand({
      Bucket: config.bucketName,
      Key: key,
    })
  );
}

/**
 * Node 에서 SDK 는 Node Readable 을, 브라우저·edge 에서는 웹 스트림을 돌려준다. 어느 쪽이든 웹 스트림으로 맞춘다.
 * Readable 을 그대로 응답에 넘기면 R2 가 응답을 멈춘 사이 내려받기가 끊겼을 때 R2 연결이 닫히지 않는다.
 */
function toWebBody(body: unknown): ReadableStream {
  if (typeof (body as ReadableStream).getReader === 'function') return body as ReadableStream;
  return nodeToWebStream(body as Readable);
}

/**
 * R2에서 파일 조회. body 는 응답 본문으로 바로 쓸 수 있는 웹 스트림이다.
 */
export async function getFromR2(key: string): Promise<{ body: ReadableStream; contentType: string } | null> {
  const client = getClient();
  const config = getConfig();

  if (!client || !config) {
    throw AppError.serviceUnavailable('R2 storage is not configured');
  }

  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: config.bucketName,
        Key: key,
      })
    );

    if (!response.Body) return null;

    return {
      body: toWebBody(response.Body),
      contentType: response.ContentType || 'application/octet-stream',
    };
  } catch (error: any) {
    if (error.name === 'NoSuchKey') return null;
    throw error;
  }
}
