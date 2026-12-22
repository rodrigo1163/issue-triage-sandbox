import z from 'zod';

export const envSchema = z.object({
  AWS_REGION: z.string().min(1),
  SQS_QUEUE_URL: z.url(),
  AWS_PROFILE: z.string().min(1),
  DATABASE_URL: z.url(),
  OPENROUTER_API_KEY: z.string().min(1),
  OPENROUTER_MODEL: z.string().min(1),
  GITHUB_TOKEN: z.string().min(1),
  GITHUB_API_URL: z.url().default('https://api.github.com'),
});

export type Env = z.infer<typeof envSchema>;
