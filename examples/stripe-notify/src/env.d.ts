// Optional secret, so it can't be in `secrets.required` (deploys would fail without it).
interface Env {
  STRIPE_API_KEY?: string;
}
