import {
  IsString,
  IsOptional,
  IsUUID,
  IsInt,
  IsIn,
  MaxLength,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

export const COVER_LETTER_TONES = ['formal', 'casual', 'creative'] as const;
export type CoverLetterTone = (typeof COVER_LETTER_TONES)[number];

export const COVER_LETTER_LENGTHS = ['short', 'medium', 'long'] as const;
export type CoverLetterLength = (typeof COVER_LETTER_LENGTHS)[number];

export class CreateCoverLetterDto {
  @IsString()
  @MaxLength(255)
  title!: string;

  @IsOptional()
  @IsUUID()
  targetPostingId?: string;
}

export class UpdateCoverLetterDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsUUID()
  targetPostingId?: string;
}

export class AddCoverLetterItemDto {
  @IsString()
  @MaxLength(1000)
  question!: string;

  @IsString()
  answer!: string;

  @IsInt()
  @Min(0)
  order!: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  tag?: string;

  @IsOptional()
  @IsUUID()
  sourceResumeId?: string;
}

export class UpdateCoverLetterItemDto {
  @IsOptional()
  @IsString()
  answer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  question?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  tag?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

export class GenerateCoverLetterDto {
  @IsUUID()
  targetPostingId!: string;

  @IsOptional()
  @IsUUID()
  sourceResumeId?: string;

  @IsOptional()
  @IsIn(COVER_LETTER_TONES)
  tone?: CoverLetterTone;

  @IsOptional()
  @IsIn(COVER_LETTER_LENGTHS)
  lengthPreference?: CoverLetterLength;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  additionalInstructions?: string;
}

export class ListCoverLettersQueryDto {
  @IsOptional()
  @IsUUID()
  targetPostingId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @IsOptional()
  @IsIn(['createdAt', 'updatedAt', 'title'])
  sortBy?: 'createdAt' | 'updatedAt' | 'title';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
