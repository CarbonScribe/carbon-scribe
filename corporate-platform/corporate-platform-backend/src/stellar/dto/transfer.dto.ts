import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export const DEFAULT_MAX_BATCH_TRANSFERS = 100;

function getMaxBatchTransferSize(): number {
  const configuredLimit = process.env.MAX_BATCH_TRANSFERS;
  if (configuredLimit === undefined) {
    return DEFAULT_MAX_BATCH_TRANSFERS;
  }

  const limit = Number(configuredLimit);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('MAX_BATCH_TRANSFERS must be a positive safe integer');
  }

  return limit;
}

/** Batches larger than this must be split. Keep the default in sync with the frontend. */
export const MAX_BATCH_TRANSFER_SIZE = getMaxBatchTransferSize();

export class InitiateTransferDto {
  @IsString()
  purchaseId: string;

  @IsString()
  companyId: string;

  @IsString()
  projectId: string;

  @IsInt()
  @Min(1)
  amount: number;

  @IsString()
  contractId: string;

  @IsString()
  fromAddress: string;

  @IsString()
  toAddress: string;
}

export class BatchTransferDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_TRANSFER_SIZE)
  @ValidateNested({ each: true })
  @Type(() => InitiateTransferDto)
  transfers: InitiateTransferDto[];
}

export class TransferHistoryQueryDto {
  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  limit?: number = 20;

  @IsOptional()
  @IsIn(['FAILED', 'SUBMITTED', 'PENDING', 'CONFIRMED'])
  status?: 'FAILED' | 'SUBMITTED' | 'PENDING' | 'CONFIRMED';

  @IsOptional()
  @IsString()
  walletAddress?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsISO8601()
  fromDate?: string;

  @IsOptional()
  @IsISO8601()
  toDate?: string;
}
