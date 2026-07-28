import { IsOptional, IsUUID } from 'class-validator';

export class ApplyDto {
  @IsOptional()
  @IsUUID('4')
  resumeId?: string;

  @IsOptional()
  @IsUUID('4')
  coverLetterId?: string;
}
