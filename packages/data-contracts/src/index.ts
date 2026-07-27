export { users, userProfiles } from "./schema/index.js";

export type { InferSelectModel, InferInsertModel } from "drizzle-orm";

import type { InferSelectModel, InferInsertModel } from "drizzle-orm";
import type { users, userProfiles } from "./schema/index.js";

export type User = InferSelectModel<typeof users>;
export type NewUser = InferInsertModel<typeof users>;
export type UserProfile = InferSelectModel<typeof userProfiles>;
export type NewUserProfile = InferInsertModel<typeof userProfiles>;
