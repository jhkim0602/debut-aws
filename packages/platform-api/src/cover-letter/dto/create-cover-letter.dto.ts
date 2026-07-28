import { IsString, IsOptional, IsUUID, MaxLength } from 'class-validator';

export class CreateCoverLetterDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsUUID()
  targetPostingId?: string;
}
