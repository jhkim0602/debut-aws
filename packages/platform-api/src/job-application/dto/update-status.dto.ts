import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export const VALID_STATUSES = [
  'bookmarked',
  'applying',
  'applied',
  'interview',
  'offered',
  'rejected',
  'accepted',
] as const;

export type PostingStatus = (typeof VALID_STATUSES)[number];

export class UpdateStatusDto {
  @IsNotEmpty()
  @IsIn(VALID_STATUSES)
  status!: PostingStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
