import NextAuth from "next-auth";
import CognitoProvider from "next-auth/providers/cognito";
import CredentialsProvider from "next-auth/providers/credentials";

const providers = [];

if (process.env.NODE_ENV === "development" && process.env.DEV_AUTH_BYPASS === "true") {
  providers.push(
    CredentialsProvider({
      id: "dev-login",
      name: "Dev Login",
      credentials: {
        email: { label: "Email", type: "text", placeholder: "dev@localhost" },
      },
      async authorize() {
        return {
          id: "dev-user-001",
          email: "dev@localhost",
          name: "Dev User",
        };
      },
    })
  );
} else {
  providers.push(
    CognitoProvider({
      clientId: process.env.COGNITO_CLIENT_ID!,
      clientSecret: process.env.COGNITO_CLIENT_SECRET!,
      issuer: process.env.COGNITO_ISSUER!,
    })
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers,
  callbacks: {
    async jwt({ token, account }) {
      if (account) {
        token.accessToken = account.access_token ?? "dev-token";
      }
      return token;
    },
    async session({ session, token }) {
      session.accessToken = (token.accessToken as string) ?? "dev-token";
      return session;
    },
  },
  pages: {
    signIn: "/auth/login",
  },
});

declare module "next-auth" {
  interface Session {
    accessToken: string;
  }
}
