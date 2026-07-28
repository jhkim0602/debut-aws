import { IsString, IsInt, IsObject, IsIn, Min } from 'class-validator';

export const SECTION_TYPES = ['summary', 'experience', 'education', 'skills', 'certifications', 'custom'] as const;
export type SectionType = typeof SECTION_TYPES[number];

export class CreateSectionDto {
  @IsString()
  @IsIn(SECTION_TYPES)
  type!: SectionType;

  @IsInt()
  @Min(0)
  order!: number;

  @IsObject()
  content!: Record<string, unknown>;
}
