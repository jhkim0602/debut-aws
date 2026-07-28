import { IsIn, IsObject } from 'class-validator';

export class CreateSessionDto {
  @IsIn(['behavioral', 'technical', 'portfolio'])
  type!: 'behavioral' | 'technical' | 'portfolio';

  @IsObject()
  config!: Record<string, unknown>;
}
