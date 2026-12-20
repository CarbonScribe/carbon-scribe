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

/** Batches larger than this must be split — kept in sync with the frontend's MAX_BATCH_SIZE. */
export const MAX_BATCH_TRANSFER_SIZE = 100;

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
