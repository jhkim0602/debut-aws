import { IsString, IsOptional, MaxLength, Matches } from 'class-validator';

export class CreatePortfolioDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(100)
  @Matches(/^[a-z0-9-]+$/, { message: 'slug must contain only lowercase letters, numbers, and hyphens' })
  slug!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
