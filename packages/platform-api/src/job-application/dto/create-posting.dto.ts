import { IsNotEmpty, IsOptional, IsString, IsUrl, MaxLength, IsDateString } from 'class-validator';

export class CreatePostingDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(255)
  company!: string;

  @IsNotEmpty()
  @IsString()
  @MaxLength(255)
  position!: string;

  @IsNotEmpty()
  @IsUrl()
  @MaxLength(1024)
  url!: string;

  @IsOptional()
  @IsDateString()
  deadline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;
}
