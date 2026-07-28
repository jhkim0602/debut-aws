import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class AddTimelineNoteDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(2000)
  content!: string;
}
