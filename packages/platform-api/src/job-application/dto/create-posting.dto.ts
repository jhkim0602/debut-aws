import { IsString, IsOptional, IsUrl, MaxLength } from 'class-validator';

export class CreatePostingDto {
  @IsString()
  @MaxLength(200)
  company!: string;

  @IsString()
  @MaxLength(200)
  position!: string;

  @IsUrl()
  url!: string;

  @IsOptional()
  @IsString()
  deadline?: string;
}
