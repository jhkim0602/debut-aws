import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { users, userProfiles } from '@aws-debut/data-contracts';
import { Principal } from '../auth/jwt.strategy';
import { UpdateProfileDto } from './update-profile.dto';

@Injectable()
export class ProfileService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findOrCreate(principal: Principal) {
    const existing = await this.db
      .select()
      .from(users)
      .where(eq(users.cognitoSub, principal.sub))
      .limit(1);

    if (existing.length > 0) {
      const profile = await this.db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, existing[0].id))
        .limit(1);

      return { user: existing[0], profile: profile[0] ?? null };
    }

    const [newUser] = await this.db
      .insert(users)
      .values({ cognitoSub: principal.sub, email: principal.email })
      .returning();

    const [newProfile] = await this.db
      .insert(userProfiles)
      .values({ userId: newUser.id, displayName: principal.email.split('@')[0] })
      .returning();

    return { user: newUser, profile: newProfile };
  }

  async update(sub: string, dto: UpdateProfileDto) {
    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.cognitoSub, sub))
      .limit(1);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const [updated] = await this.db
      .update(userProfiles)
      .set({ ...dto, updatedAt: new Date() })
      .where(eq(userProfiles.userId, user.id))
      .returning();

    return { user, profile: updated };
  }
}
