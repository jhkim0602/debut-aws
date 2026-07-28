import { IsOptional, IsUUID } from 'class-validator';

export class ApplyJobDto {
  @IsOptional()
  @IsUUID()
  resumeId?: string;

  @IsOptional()
  @IsUUID()
  coverLetterId?: string;
}
