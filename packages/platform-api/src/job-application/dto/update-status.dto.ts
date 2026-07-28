import { IsIn } from 'class-validator';

export class UpdateStatusDto {
  @IsIn(['bookmarked', 'applying', 'applied', 'interview', 'offered', 'rejected', 'accepted'])
  status!: 'bookmarked' | 'applying' | 'applied' | 'interview' | 'offered' | 'rejected' | 'accepted';
}
