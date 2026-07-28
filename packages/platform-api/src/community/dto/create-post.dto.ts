import { IsString, IsOptional, IsIn, MaxLength } from 'class-validator';

export class CreatePostDto {
  @IsString()
  @MaxLength(200)
  title!: string;

  @IsString()
  @MaxLength(10000)
  content!: string;

  @IsOptional()
  @IsIn(['discussion', 'question', 'announcement', 'resource'])
  type?: 'discussion' | 'question' | 'announcement' | 'resource';
}
