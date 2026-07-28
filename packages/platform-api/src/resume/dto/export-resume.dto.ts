import { IsString, IsOptional } from 'class-validator';

export class ExportResumeDto {
  @IsOptional()
  @IsString()
  templateId?: string;

  @IsOptional()
  @IsString()
  format?: string;
}
