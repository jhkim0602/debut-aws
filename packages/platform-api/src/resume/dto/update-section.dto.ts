import { IsInt, IsObject, IsOptional, Min } from 'class-validator';

export class UpdateSectionDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;

  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;
}
