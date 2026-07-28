import { IsArray, IsIn, IsNotEmpty, IsOptional, IsInt, Min, ArrayMinSize, IsUUID } from 'class-validator';
import { Type } from 'class-transformer';
import { VALID_STATUSES, PostingStatus } from './update-status.dto';

export class BulkUpdateStatusDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  ids!: string[];

  @IsNotEmpty()
  @IsIn(VALID_STATUSES)
  status!: PostingStatus;
}

export class BulkArchiveDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  olderThanDays?: number = 90;
}
