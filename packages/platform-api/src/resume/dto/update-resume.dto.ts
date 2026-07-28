import { IsString, MaxLength, IsOptional, IsUUID, IsObject } from 'class-validator';

export class UpdateResumeDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsUUID()
  targetPostingId?: string;

  @IsOptional()
  @IsString()
  templateId?: string;

  @IsOptional()
  @IsObject()
  sourceMetadata?: Record<string, unknown>;
}
