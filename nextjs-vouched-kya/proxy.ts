import { withCheckpoint } from "@kya-os/checkpoint-nextjs";

export default withCheckpoint({
  // Reports every request to our Vouched KYA dashboard
  apiKey: process.env.CHECKPOINT_API_KEY,

  // Downloads the policies we deploy in our dashboard
  projectId: process.env.CHECKPOINT_PROJECT_ID,

  // Enforce mode: block every request our policy forbids
  enforcementMode: "enforce",

  // Runs after Vouched KYA classifies each request
  onResult: (result, request) => {
    const { detectionClass, detectedAgent, confidence, verificationMethod } = result.detectionDetail;
    console.log(
      `${request.nextUrl.pathname}: ${result.decision.kind} ${detectionClass.type} ${detectedAgent?.name ?? ""} (${Math.round(confidence)}%) ${verificationMethod}`,
    );
  },
});

export const config = {
  // Run on every page, but skip Next.js' static files
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
