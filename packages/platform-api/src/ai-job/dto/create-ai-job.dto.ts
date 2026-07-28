import { IsIn, IsObject } from 'class-validator';

export class CreateAiJobDto {
  @IsIn(['resume_tailor', 'cover_letter_generate', 'interview_feedback', 'portfolio_generate'])
  type!: 'resume_tailor' | 'cover_letter_generate' | 'interview_feedback' | 'portfolio_generate';

  @IsObject()
  input!: Record<string, unknown>;
}
