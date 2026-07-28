import { IsString, MaxLength, IsOptional, IsUUID } from 'class-validator';

export class CreateResumeDto {
  @IsString()
  @MaxLength(255)
  title!: string;

  @IsOptional()
  @IsUUID()
  targetPostingId?: string;

  @IsOptional()
  @IsString()
  templateId?: string;
}
