import { IsOptional, IsString, IsUrl, MaxLength, IsDateString } from 'class-validator';

export class UpdatePostingDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  company?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  position?: string;

  @IsOptional()
  @IsUrl()
  @MaxLength(1024)
  url?: string;

  @IsOptional()
  @IsDateString()
  deadline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;
}
