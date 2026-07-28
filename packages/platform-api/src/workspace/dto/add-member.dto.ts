import { IsOptional, IsIn, IsUUID } from 'class-validator';

export class AddMemberDto {
  @IsUUID()
  userId!: string;

  @IsOptional()
  @IsIn(['owner', 'editor', 'viewer'])
  role?: 'owner' | 'editor' | 'viewer';
}
