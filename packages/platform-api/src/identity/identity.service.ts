import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { users } from '@aws-debut/data-contracts';
import { Principal } from '../auth/jwt.strategy';

@Injectable()
export class IdentityService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async resolveOrCreate(principal: Principal) {
    const [existing] = await this.db
      .select()
      .from(users)
      .where(eq(users.cognitoSub, principal.sub))
      .limit(1);

    if (existing) return existing;

    const [created] = await this.db
      .insert(users)
      .values({
        cognitoSub: principal.sub,
        email: principal.email,
        displayName: principal.cognitoUsername,
      })
      .returning();

    return created;
  }

  async findBySub(sub: string) {
    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.cognitoSub, sub))
      .limit(1);

    return user ?? null;
  }

  async findById(id: string) {
    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);

    return user ?? null;
  }
}
