import { IsString, IsOptional, IsIn, MaxLength } from 'class-validator';

export class CreateWorkspaceDto {
  @IsString()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsIn(['personal', 'team'])
  type?: 'personal' | 'team';
}
