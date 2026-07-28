import { IsString, MaxLength } from 'class-validator';

export class CreateResumeDto {
  @IsString()
  @MaxLength(200)
  title!: string;
}
