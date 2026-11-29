import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { 
  CHARITY_FEE_BPS,
  BUYBACK_FEE_BPS,
  CREATOR_FEE_BPS,
  LEGACY_CHARITY_BPS,
  LEGACY_BUYBACK_BPS,
  LEGACY_CREATOR_BPS,
  tokenLaunchFormSchema,
  charityApplicationSchema,
  CHARITY_STATUS,
  TOKEN_APPROVAL_STATUS,
  type Charity,
  users,
} from "@shared/schema";
import { isValidSolanaPublicKey, isValidTxSignature } from "@shared/solana";
import { computeFeeSplit, deriveTierFromBps, resolveDonationTier } from "@shared/feeSplit";
import { getTokenCharityShare, readOnChainSplit } from "./charity-fees";
import { registerSeoRoutes } from "./seo";
import { registerTestLaunchRoute } from "./test-launch";
import { registerTxCheckRoute } from "./launch-tx-check";
import { registerLaunchExclusionGuard } from "./launch-exclusion";
import { claimLaunchRequest, registerLaunchRequestGuard, registerLaunchRequestRoutes } from "./launch-requests";
import { sendLaunchPermissionRequestEmail, sendLaunchRequestDecisionEmail } from "./email-service";
import { splitLines, SPLIT_COPY } from "@shared/launch-split-copy";
import type { DonationTier } from "@shared/feeSplit";
import { seedPublicCharities } from "./charity-fallback";
import { registerRetiredCharityEmailRoutes } from "./retired-routes";
import { registerCharityOnboardingRoutes } from "./charity-onboarding";
import { isCharityOnboarded } from "@shared/charities";
import { normalizeXHandle } from "@shared/x-handle";
import { EXCLUDED_ORGANIZATION_MESSAGE, isExcludedOrganization, withoutExcludedOrganizations } from "@shared/excluded-organizations";
import { toPublicBuyback, toPublicCharity, toPublicToken } from "@shared/public";
import { z } from "zod";
import { randomUUID, randomBytes, timingSafeEqual } from "crypto";
import * as bagsSDK from "./bags-sdk";
import { BagsApiError } from "./bags-sdk";
import bs58Pkg from "bs58";
// Handle ESM/CommonJS interop for bs58
const bs58 = (bs58Pkg as any).default ?? bs58Pkg;
import nacl from "tweetnacl";
import * as buybackService from "./buyback-service";
import { sendCharityApprovalEmail, generateApprovalLink, sendCharityVerificationEmail } from "./email-service";
import {
  EMAIL_NOT_SENT_MESSAGE,
  confirmXLink,
  isEmailVerificationTokenExpired,
  issueEmailVerification,
  registerResendVerificationRoute,
} from "./charity-verification";
import { registerObjectStorageRoutes } from "./replit_integrations/object_storage";
import { setupAuth, registerAuthRoutes, isAuthenticated, authStorage } from "./replit_integrations/auth";
import { db } from "./db";
import { eq } from "drizzle-orm";

// Admin secret for approving charities - REQUIRED in all environments
// SECURITY FIX: No bypass allowed - must always set ADMIN_SECRET
function isAdminAuthorized(secret: string | undefined): boolean {
  const adminSecret = process.env.ADMIN_SECRET;
  
  if (!adminSecret) {
    console.error("SECURITY: ADMIN_SECRET not set - admin endpoints are disabled");
    return false;
  }
  
  if (!secret) {
    return false;
  }
  
  // Use crypto.timingSafeEqual for constant-time comparison to prevent timing attacks
  // Both buffers must be same length for timingSafeEqual
  const secretBuffer = Buffer.from(secret);
  const adminSecretBuffer = Buffer.from(adminSecret);
  
  if (secretBuffer.length !== adminSecretBuffer.length) {
    return false;
  }
  
  return timingSafeEqual(secretBuffer, adminSecretBuffer);
}

// Simple in-memory rate limiter
const rateLimitStore = new Map<string, { count: number; resetTime: number }>();
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 30; // Max requests per window

function getRateLimitKey(req: any): string {
  // Use IP address as identifier
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || 
             req.socket?.remoteAddress || 
             'unknown';
  return ip;
}

function checkRateLimit(key: string, maxRequests: number = RATE_LIMIT_MAX_REQUESTS): { allowed: boolean; remaining: number; resetIn: number } {
  const now = Date.now();
  const record = rateLimitStore.get(key);
  
  // Clean up expired entries periodically
  if (rateLimitStore.size > 10000) {
    const entries = Array.from(rateLimitStore.entries());
    for (const [k, v] of entries) {
      if (now > v.resetTime) rateLimitStore.delete(k);
    }
  }
  
  if (!record || now > record.resetTime) {
    rateLimitStore.set(key, { count: 1, resetTime: now + RATE_LIMIT_WINDOW });
    return { allowed: true, remaining: maxRequests - 1, resetIn: RATE_LIMIT_WINDOW };
  }
  
  if (record.count >= maxRequests) {
    return { allowed: false, remaining: 0, resetIn: record.resetTime - now };
  }
  
  record.count++;
  return { allowed: true, remaining: maxRequests - record.count, resetIn: record.resetTime - now };
}

// Rate limiting middleware factory
function rateLimitMiddleware(maxRequests: number = RATE_LIMIT_MAX_REQUESTS) {
  return (req: any, res: any, next: any) => {
    // Count per IP and per route, so each limit applies to its own route
    const key = `${getRateLimitKey(req)}:${req.method}:${req.route?.path ?? req.path}`;
    const result = checkRateLimit(key, maxRequests);
    
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', Math.ceil(result.resetIn / 1000));
    
    if (!result.allowed) {
      return res.status(429).json({ 
        error: "Too many requests. Please try again later.",
        retryAfter: Math.ceil(result.resetIn / 1000)
      });
    }
    
    next();
  };
}

// Generate a secure random token
function generateToken(): string {
  return randomBytes(32).toString("hex");
}

// SECURITY: Strict Solana public key validation (base58, exactly 32 bytes), shared with client and seed
const isValidSolanaAddress = isValidSolanaPublicKey;

// Extend the shared schema with creatorWallet and charity source info
// Uses same validation rules as tokenLaunchFormSchema for consistency
// Note: creatorWallet min length reduced to 10 to allow test wallet addresses
// Real wallet validation happens in the actual signing process
const tokenLaunchRequestSchema = tokenLaunchFormSchema.extend({
  creatorWallet: z.string().min(10, "Invalid wallet address"),
  charitySource: z.enum(["change", "local"]).default("change"),
  charitySolanaAddress: z.string().nullable().optional(), // For Change API charities - can be null if using Twitter
  isTest: z.boolean().optional().default(false), // Test mode flag
  // Creator can donate 0%, 25%, 50%, 75%, or 100% of their 20% share to charity
  donateCreatorPercent: z.number().min(0).max(100).optional().default(0),
  // Legacy: keep for backward compat during transition, will be removed
  donateCreatorShare: z.boolean().optional(),
});

// Import Change API for server-side verification
import * as changeApi from "./change-api";

// Helper function to verify Change API charity and get wallet address
// This centralizes wallet verification to prevent spoofing across all token endpoints
async function verifyChangeCharityWallet(
  charityId: string, 
  charitySource: string, 
  providedAddress?: string
): Promise<{ valid: boolean; walletAddress?: string; error?: string }> {
  if (charitySource !== "change") {
    return { valid: true }; // Local charities verified separately
  }
  
  try {
    const nonprofit = await changeApi.getNonprofitById(charityId);
    if (!nonprofit) {
      return { valid: false, error: "Charity not found in Change API" };
    }
    
    if (!changeApi.hasValidSolanaWallet(nonprofit)) {
      return { valid: false, error: "This charity doesn't have a Solana wallet yet" };
    }
    
    const verifiedAddress = nonprofit.crypto?.solana_address || undefined;
    
    // SECURITY: Validate the address from Change API is a valid Solana address
    // This protects against malformed upstream data
    if (!verifiedAddress || !isValidSolanaAddress(verifiedAddress)) {
      console.warn(`Invalid Solana address from Change API for ${charityId}: ${verifiedAddress}`);
      return { valid: false, error: "Charity has an invalid Solana wallet address" };
    }
    
    // Verify the client-provided address matches (if provided)
    if (providedAddress && providedAddress !== verifiedAddress) {
      console.warn(`Wallet address mismatch for ${charityId}: provided=${providedAddress}, verified=${verifiedAddress}`);
      return { valid: false, error: "Wallet address verification failed" };
    }
    
    return { valid: true, walletAddress: verifiedAddress };
  } catch (error) {
    console.error("Change API verification error:", error);
    return { valid: false, error: "Failed to verify charity wallet" };
  }
}

// Simple in-memory cache for Change API search results
const searchCache = new Map<string, { data: any; timestamp: number }>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_SIZE = 100;

function getCachedSearch(cacheKey: string): any | null {
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }
  if (cached) {
    searchCache.delete(cacheKey);
  }
  return null;
}

function setCachedSearch(cacheKey: string, data: any): void {
  // Clear old entries if cache is too large
  if (searchCache.size >= MAX_CACHE_SIZE) {
    const firstKey = searchCache.keys().next().value;
    if (firstKey) searchCache.delete(firstKey);
  }
  searchCache.set(cacheKey, { data, timestamp: Date.now() });
}

// Test tokens (stored before test launches became a dry run) never appear publicly.
// getLaunchedTokens already filters them in SQL; this is a second check at the route.
function withoutTestTokens<T extends { isTest: boolean | null }>(tokens: T[]): T[] {
  return tokens.filter((token) => !token.isTest);
}

// Slow startup work, run in the background once the server is listening so "/"
// (the deploy health check) answers immediately. Errors are logged, never thrown.
export function runStartupTasks(): void {
  storage.seedDefaultCharities().then(
    () => console.log("Charity seed complete"),
    (error) => console.error("Charity seed failed on startup; continuing without it:", error)
  );
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  
  // Crawler files, registered before auth/session middleware and the SPA catch-all
  registerSeoRoutes(app, async () => withoutTestTokens(await storage.getLaunchedTokens()));

  // Setup Replit Auth BEFORE other routes
  await setupAuth(app);
  registerAuthRoutes(app);
  
  // The charity seed runs in runStartupTasks() after the server is listening
  
  // Initialize buyback service (auto-buys FYI with platform fees)
  buybackService.initBuybackService();
  
  // Register object storage routes for image uploads
  registerObjectStorageRoutes(app, { rateLimit: rateLimitMiddleware(10) });

  // === USER WALLET CONNECTION ENDPOINTS ===
  
  // Get user's connected wallet
  app.get("/api/user/wallet", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: "User not authenticated" });
      }
      
      const user = await authStorage.getUser(userId);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      
      res.json({ 
        walletAddress: user.walletAddress || null,
        walletConnectedAt: user.walletConnectedAt || null
      });
    } catch (error) {
      console.error("Get wallet error:", error);
      res.status(500).json({ error: "Failed to get wallet" });
    }
  });
  
  // Connect wallet to user account (backend wallet storage)
  app.post("/api/user/wallet/connect", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: "User not authenticated" });
      }
      
      const { walletAddress, signature, message } = req.body;
      
      // Validate wallet address format
      if (!walletAddress || !isValidSolanaAddress(walletAddress)) {
        return res.status(400).json({ error: "Invalid wallet address" });
      }
      
      // Verify the signature to prove wallet ownership
      if (!signature || !message) {
        return res.status(400).json({ error: "Signature and message required" });
      }
      
      try {
        const messageBytes = new TextEncoder().encode(message);
        const signatureBytes = bs58.decode(signature);
        const publicKeyBytes = bs58.decode(walletAddress);
        
        const isValid = nacl.sign.detached.verify(messageBytes, signatureBytes, publicKeyBytes);
        if (!isValid) {
          return res.status(400).json({ error: "Invalid signature" });
        }
      } catch (e) {
        return res.status(400).json({ error: "Failed to verify signature" });
      }
      
      // Update user with wallet address
      await db.update(users)
        .set({ 
          walletAddress, 
          walletConnectedAt: new Date(),
          updatedAt: new Date()
        })
        .where(eq(users.id, userId));
      
      res.json({ 
        success: true, 
        walletAddress,
        message: "Wallet connected successfully" 
      });
    } catch (error) {
      console.error("Connect wallet error:", error);
      res.status(500).json({ error: "Failed to connect wallet" });
    }
  });
  
  // Disconnect wallet from user account
  app.post("/api/user/wallet/disconnect", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: "User not authenticated" });
      }
      
      await db.update(users)
        .set({ 
          walletAddress: null, 
          walletConnectedAt: null,
          updatedAt: new Date()
        })
        .where(eq(users.id, userId));
      
      res.json({ success: true, message: "Wallet disconnected successfully" });
    } catch (error) {
      console.error("Disconnect wallet error:", error);
      res.status(500).json({ error: "Failed to disconnect wallet" });
    }
  });

  // Update user profile (display name)
  app.patch("/api/user/profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: "User not authenticated" });
      }
      
      const { displayName } = req.body;
      
      // Validate display name (optional, max 50 chars)
      if (displayName !== undefined && displayName !== null) {
        if (typeof displayName !== 'string') {
          return res.status(400).json({ error: "Display name must be a string" });
        }
        if (displayName.length > 50) {
          return res.status(400).json({ error: "Display name must be 50 characters or less" });
        }
      }
      
      const updatedUser = await db.update(users)
        .set({ 
          displayName: displayName?.trim() || null,
          updatedAt: new Date()
        })
        .where(eq(users.id, userId))
        .returning();
      
      if (updatedUser.length === 0) {
        return res.status(404).json({ error: "User not found" });
      }
      
      res.json({ success: true, user: updatedUser[0] });
    } catch (error) {
      console.error("Update profile error:", error);
      res.status(500).json({ error: "Failed to update profile" });
    }
  });

  // === CONFIG ENDPOINTS ===
  
  // Get featured project config (token mint loaded from env var)
  app.get("/api/config/featured-project", (req, res) => {
    const tokenMint = process.env.FEATURED_TOKEN_MINT;
    if (!tokenMint) {
      return res.status(500).json({ error: "Featured project not configured" });
    }
    res.json({
      name: "Food Yoga International",
      tokenMint,
      bagsUrl: `https://bags.fm/${tokenMint}`,
      description: "Supporting plant-based meals for the hungry worldwide",
      category: "hunger",
    });
  });

  // === CHARITY ENDPOINTS ===
  
  // Get all verified charities
  app.get("/api/charities", async (req, res) => {
    try {
      const charities = await storage.getVerifiedCharities();
      res.json(withoutExcludedOrganizations(charities).map(toPublicCharity));
    } catch (error) {
      // Fail safe: serve the seeded list so the directory and launch form keep working
      console.error("Get charities error, serving the seeded list:", error instanceof Error ? error.message : error);
      res.json(seedPublicCharities());
    }
  });

  // Get charity by ID: registered with the onboarding routes (server/charity-onboarding.ts),
  // so a merged record's id resolves to the record it was merged into

  // === CHARITY VERIFICATION ENDPOINTS ===

  // Verify EIN against Every.org API
  app.post("/api/charities/verify-ein", rateLimitMiddleware(10), async (req, res) => {
    try {
      const { ein } = req.body;
      
      if (!ein) {
        return res.status(400).json({
          success: false,
          error: "EIN (Tax ID) is required",
        });
      }

      // Clean EIN - remove dashes and spaces
      const cleanEin = ein.replace(/[-\s]/g, "");
      
      // Validate EIN format (9 digits for US nonprofits)
      if (!/^\d{9}$/.test(cleanEin)) {
        return res.status(400).json({
          success: false,
          error: "Invalid EIN format. Please enter a 9-digit Tax ID (e.g., 12-3456789)",
        });
      }

      // Check if a charity with this EIN already exists
      const existingByEin = await storage.getCharityByEin(cleanEin);
      if (existingByEin) {
        // Don't reveal the existing application's ID or status to whoever enters the EIN
        return res.status(400).json({
          success: false,
          error: "A charity with this EIN has already been registered",
        });
      }

      // Get Every.org API key
      const everyOrgApiKey = process.env.EVERY_ORG_API_KEY;
      if (!everyOrgApiKey) {
        console.error("EVERY_ORG_API_KEY not configured");
        return res.status(503).json({
          success: false,
          error: "Charity verification service is temporarily unavailable",
        });
      }

      // Query Every.org API
      const everyOrgUrl = `https://partners.every.org/v0.2/nonprofit/${cleanEin}?apiKey=${everyOrgApiKey}`;
      const everyOrgResponse = await fetch(everyOrgUrl);
      
      if (!everyOrgResponse.ok) {
        if (everyOrgResponse.status === 404) {
          return res.status(404).json({
            success: false,
            error: "No nonprofit found with this EIN. Please verify your Tax ID is correct.",
          });
        }
        console.error("Every.org API error:", everyOrgResponse.status, await everyOrgResponse.text());
        return res.status(502).json({
          success: false,
          error: "Unable to verify charity at this time. Please try again later.",
        });
      }

      const everyOrgData = await everyOrgResponse.json();
      const nonprofit = everyOrgData?.data?.nonprofit;
      
      if (!nonprofit) {
        return res.status(404).json({
          success: false,
          error: "No nonprofit found with this EIN",
        });
      }

      // Political advocacy organizations are not listed
      if (isExcludedOrganization({ name: nonprofit.name, ein: nonprofit.ein ?? cleanEin })) {
        return res.status(400).json({ success: false, error: EXCLUDED_ORGANIZATION_MESSAGE });
      }

      // Return verified nonprofit data
      res.json({
        success: true,
        nonprofit: {
          ein: nonprofit.ein,
          name: nonprofit.name,
          description: nonprofit.description || nonprofit.descriptionLong || "",
          website: nonprofit.websiteUrl || "",
          logoUrl: nonprofit.logoUrl || "",
          profileUrl: nonprofit.profileUrl || "",
          location: nonprofit.locationAddress || "",
          isDisbursable: nonprofit.isDisbursable || false,
          everyOrgId: nonprofit.id,
          everyOrgSlug: nonprofit.primarySlug,
          category: nonprofit.nteeCodeMeaning?.majorMeaning || "Other",
        },
      });
    } catch (error) {
      console.error("EIN verification error:", error);
      res.status(500).json({
        success: false,
        error: "Failed to verify charity",
      });
    }
  });

  // Submit a charity application
  // Rate limited: 5 requests per minute (charity applications are rare)
  app.post("/api/charities/apply", rateLimitMiddleware(5), async (req, res) => {
    try {
      const validated = charityApplicationSchema.parse(req.body);
      const { submitterWallet, everyOrgData } = req.body;
      
      // Check if charity with this email already exists
      const existingByEmail = await storage.getCharityByEmail(validated.email);
      if (existingByEmail) {
        return res.status(400).json({
          success: false,
          error: "A charity with this email has already been submitted",
        });
      }
      
      // Check if charity with this EIN already exists
      if (validated.registrationNumber) {
        const existingByEin = await storage.getCharityByEin(validated.registrationNumber);
        if (existingByEin) {
          return res.status(400).json({
            success: false,
            error: "A charity with this EIN has already been submitted",
          });
        }
      }

      // SERVER-SIDE VERIFICATION: If everyOrgData is provided, verify the EIN against Every.org again
      // This prevents clients from bypassing verification by submitting fake everyOrgData
      let verifiedEveryOrgData = null;
      if (everyOrgData && validated.registrationNumber) {
        const everyOrgApiKey = process.env.EVERY_ORG_API_KEY;
        if (everyOrgApiKey) {
          const cleanEin = validated.registrationNumber.replace(/[-\s]/g, "");
          const everyOrgUrl = `https://partners.every.org/v0.2/nonprofit/${cleanEin}?apiKey=${everyOrgApiKey}`;
          
          try {
            const everyOrgResponse = await fetch(everyOrgUrl);
            if (everyOrgResponse.ok) {
              const everyOrgResult = await everyOrgResponse.json();
              const nonprofit = everyOrgResult.data?.nonprofit;
              
              if (nonprofit && nonprofit.ein === cleanEin) {
                // Server-verified: use server-fetched data, not client data
                verifiedEveryOrgData = {
                  everyOrgId: nonprofit.id,
                  everyOrgSlug: nonprofit.primarySlug,
                  everyOrgName: nonprofit.name,
                  everyOrgDescription: nonprofit.description || nonprofit.descriptionLong || "",
                  everyOrgWebsite: nonprofit.websiteUrl || "",
                  everyOrgLogoUrl: nonprofit.logoUrl || "",
                  everyOrgIsDisbursable: nonprofit.isDisbursable || false,
                };
              }
            }
          } catch (verifyError) {
            console.error("Failed to verify EIN with Every.org during apply:", verifyError);
            // Continue without EIN_VERIFIED status
          }
        }
      }

      // Create the charity - only set EIN_VERIFIED if server verified the data
      const charity = await storage.createCharity({
        name: validated.name,
        description: validated.description,
        category: validated.category,
        website: validated.website,
        email: validated.email,
        walletAddress: validated.walletAddress || null,
        twitterHandle: validated.twitterHandle || null,
        payoutMethod: validated.payoutMethod || "wallet",
        registrationNumber: validated.registrationNumber,
        submitterWallet: submitterWallet || null,
        status: verifiedEveryOrgData ? CHARITY_STATUS.EIN_VERIFIED : CHARITY_STATUS.PENDING,
        everyOrgId: verifiedEveryOrgData?.everyOrgId || null,
        everyOrgSlug: verifiedEveryOrgData?.everyOrgSlug || null,
        everyOrgName: verifiedEveryOrgData?.everyOrgName || null,
        everyOrgDescription: verifiedEveryOrgData?.everyOrgDescription || null,
        everyOrgWebsite: verifiedEveryOrgData?.everyOrgWebsite || null,
        everyOrgLogoUrl: verifiedEveryOrgData?.everyOrgLogoUrl || null,
        everyOrgIsDisbursable: verifiedEveryOrgData?.everyOrgIsDisbursable || null,
        everyOrgVerified: verifiedEveryOrgData ? true : false,
        everyOrgVerifiedAt: verifiedEveryOrgData ? new Date() : null,
      });

      // Generate the wallet nonce, and an expiring email token that is only ever emailed
      const walletNonce = generateToken().slice(0, 32); // Shorter nonce for wallet signing
      const { emailSent } = await issueEmailVerification({
        saveToken: (emailToken) => storage.setCharityVerificationTokens(charity.id, emailToken, walletNonce),
        sendEmail: (link) => sendCharityVerificationEmail({
          charityName: charity.name,
          charityEmail: validated.email,
          verificationLink: link,
          confirmXLink: charity.payoutMethod === "twitter" ? confirmXLink(charity.id) : undefined,
        }),
      });

      // Log the submission
      await storage.createAuditLog({
        action: "CHARITY_SUBMITTED",
        entityType: "charity",
        entityId: charity.id,
        actorWallet: submitterWallet || null,
        details: JSON.stringify({
          name: validated.name,
          email: validated.email,
          website: validated.website,
        }),
      });

      // The verification link is never returned here: it only goes to the charity's email address
      res.json({
        success: true,
        charityId: charity.id,
        emailSent,
        message: emailSent
          ? "Application submitted. We sent a verification link to your email address."
          : EMAIL_NOT_SENT_MESSAGE,
        walletNonce: walletNonce,
      });
    } catch (error) {
      console.error("Charity application error:", error);
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: error.errors.map(e => e.message).join(", "),
        });
      } else {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : "Failed to submit application",
        });
      }
    }
  });

  // Resend the verification email (rate limited; the link only goes to the application's email)
  registerResendVerificationRoute(app, {
    getCharity: (id) => storage.getCharityById(id),
    saveToken: (charityId, token) => storage.setCharityEmailVerificationToken(charityId, token),
    sendEmail: (to, link) => sendCharityVerificationEmail({
      charityName: to.name,
      charityEmail: to.email,
      verificationLink: link,
      confirmXLink: to.payoutMethod === "twitter" ? confirmXLink(to.id) : undefined,
    }),
    rateLimit: rateLimitMiddleware(3),
  });

  // Verify charity email
  app.get("/api/charities/verify/email/:token", rateLimitMiddleware(10), async (req, res) => {
    try {
      const { token } = req.params;
      const charity = await storage.getCharityByEmailToken(token);
      
      if (!charity) {
        return res.status(404).json({
          success: false,
          error: "Invalid or expired verification token",
        });
      }

      if (charity.emailVerifiedAt) {
        return res.json({
          success: true,
          message: "Email already verified",
          charityId: charity.id,
        });
      }

      if (isEmailVerificationTokenExpired(token)) {
        return res.status(410).json({
          success: false,
          error: "This verification link has expired. Request a new one from your application page.",
          charityId: charity.id,
        });
      }

      await storage.updateCharityEmailVerification(charity.id, new Date());

      await storage.createAuditLog({
        action: "CHARITY_EMAIL_VERIFIED",
        entityType: "charity",
        entityId: charity.id,
        details: JSON.stringify({ email: charity.email }),
      });

      res.json({
        success: true,
        message: "Email verified successfully",
        charityId: charity.id,
        walletNonce: charity.walletVerificationNonce,
      });
    } catch (error) {
      console.error("Email verification error:", error);
      res.status(500).json({
        success: false,
        error: "Failed to verify email",
      });
    }
  });

  // Verify wallet ownership via signature
  app.post("/api/charities/verify/wallet", rateLimitMiddleware(10), async (req, res) => {
    try {
      const { charityId, signature, publicKey } = req.body;
      
      if (!charityId || !signature || !publicKey) {
        return res.status(400).json({
          success: false,
          error: "charityId, signature, and publicKey are required",
        });
      }

      const charity = await storage.getCharityById(charityId);
      if (!charity) {
        return res.status(404).json({
          success: false,
          error: "Charity not found",
        });
      }

      // Steps run in order: the email address must be verified before the wallet
      if (!charity.emailVerifiedAt) {
        return res.status(400).json({
          success: false,
          error: "Please verify your email address before verifying your wallet.",
        });
      }

      // Check that the wallet matches the registered wallet
      if (charity.walletAddress !== publicKey) {
        return res.status(400).json({
          success: false,
          error: "Wallet address does not match the registered charity wallet",
        });
      }

      if (!charity.walletVerificationNonce) {
        return res.status(400).json({
          success: false,
          error: "No verification nonce found. Please restart the application process.",
        });
      }

      // Verify the signature
      const message = new TextEncoder().encode(
        `GoodBags Charity Verification: ${charity.walletVerificationNonce}`
      );
      const signatureBytes = bs58.decode(signature);
      const publicKeyBytes = bs58.decode(publicKey);

      const isValid = nacl.sign.detached.verify(message, signatureBytes, publicKeyBytes);

      if (!isValid) {
        return res.status(400).json({
          success: false,
          error: "Invalid signature. Please sign the message with the correct wallet.",
        });
      }

      await storage.updateCharityWalletVerification(charity.id, new Date());

      await storage.createAuditLog({
        action: "CHARITY_WALLET_VERIFIED",
        entityType: "charity",
        entityId: charity.id,
        actorWallet: publicKey,
        details: JSON.stringify({ walletAddress: publicKey }),
      });

      res.json({
        success: true,
        message: "Wallet verified successfully. Your application is now pending admin approval.",
        charityId: charity.id,
      });
    } catch (error) {
      console.error("Wallet verification error:", error);
      res.status(500).json({
        success: false,
        error: "Failed to verify wallet",
      });
    }
  });

  // Get charity verification status
  app.get("/api/charities/:id/status", rateLimitMiddleware(30), async (req, res) => {
    try {
      const charity = await storage.getCharityById(req.params.id);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }
      
      res.json({
        id: charity.id,
        name: charity.name,
        status: charity.status,
        emailVerified: !!charity.emailVerifiedAt,
        walletVerified: !!charity.walletVerifiedAt,
        approved: charity.status === CHARITY_STATUS.APPROVED,
        payoutMethod: charity.payoutMethod,
        twitterHandle: charity.twitterHandle,
        xHandleVerified: charity.xHandleVerified === true,
        onboarded: charity.status === CHARITY_STATUS.APPROVED && isCharityOnboarded(charity),
        mergedInto: charity.status === CHARITY_STATUS.MERGED ? await storage.getMergedIntoId(charity.id) : undefined,
      });
    } catch (error) {
      console.error("Get charity status error:", error);
      res.status(500).json({ error: "Failed to fetch charity status" });
    }
  });

  // === ADMIN ENDPOINTS ===

  // Get all pending charity applications (admin only)
  app.get("/api/admin/charities/pending", async (req, res) => {
    try {
      const adminSecret = req.headers["x-admin-secret"] as string;
      if (!isAdminAuthorized(adminSecret)) {
        return res.status(401).json({ error: "Unauthorized" });
      }

      const pending = await storage.getPendingCharities();
      // Also get charities awaiting approval:
      // - Wallet payout: need WALLET_VERIFIED status
      // - X account payout: need EMAIL_VERIFIED status (no wallet verification required)
      const charities = await storage.getCharities();
      const awaitingApproval = charities.filter(c => {
        const payoutMethod = (c.payoutMethod as "wallet" | "twitter") || "wallet";
        if (payoutMethod === "twitter") {
          // X account payout: only need email verification
          return c.status === CHARITY_STATUS.EMAIL_VERIFIED && c.emailVerifiedAt;
        } else {
          // Wallet payout: need wallet verification
          return c.status === CHARITY_STATUS.WALLET_VERIFIED;
        }
      });
      
      // Merged records, for the audit trail
      const merged = await Promise.all(
        charities
          .filter((c) => c.status === CHARITY_STATUS.MERGED)
          .map(async (c) => ({ id: c.id, name: c.name, mergedInto: (await storage.getMergedIntoId(c.id)) ?? null, updatedAt: c.updatedAt }))
      );

      // Excluded political advocacy organizations, with any launched tokens that reference them
      const excluded = await Promise.all(
        charities
          .filter((c) => c.status === CHARITY_STATUS.EXCLUDED)
          .map(async (c) => ({ id: c.id, name: c.name, tokens: await storage.getTokensForCharity(c.id) }))
      );

      res.json({
        pending,
        awaitingApproval,
        merged,
        excluded,
      });
    } catch (error) {
      console.error("Get pending charities error:", error);
      res.status(500).json({ error: "Failed to fetch pending charities" });
    }
  });

  // Confirm X handle, admin edit, and approval (merging into an existing directory charity)
  registerCharityOnboardingRoutes(app, {
    isAdminAuthorized,
    getCharityById: (id) => storage.getCharityById(id),
    getCharities: () => storage.getCharities(),
    updateCharityXHandle: (id, handle, verified) => storage.updateCharityXHandle(id, handle, verified),
    updateCharityFields: (id, fields) => storage.updateCharityFields(id, fields),
    updateCharityStatus: (id, status, verifiedAt) => storage.updateCharityStatus(id, status, verifiedAt),
    createAuditLog: (log) => storage.createAuditLog(log),
    getMergedIntoId: (id) => storage.getMergedIntoId(id),
    getTokensForCharity: (id) => storage.getTokensForCharity(id),
    mergeCharity: (plan) => storage.mergeCharity(plan),
    rateLimit: rateLimitMiddleware(10),
  });

  // Deny a charity (admin only)
  app.post("/api/admin/charities/:id/deny", async (req, res) => {
    try {
      const adminSecret = req.headers["x-admin-secret"] as string;
      if (!isAdminAuthorized(adminSecret)) {
        return res.status(401).json({ error: "Unauthorized" });
      }

      const { reason } = req.body;
      const charity = await storage.getCharityById(req.params.id);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }

      await storage.updateCharityStatus(charity.id, CHARITY_STATUS.DENIED);

      await storage.createAuditLog({
        action: "CHARITY_DENIED",
        entityType: "charity",
        entityId: charity.id,
        details: JSON.stringify({ name: charity.name, reason: reason || "Not specified" }),
      });

      res.json({
        success: true,
        message: "Charity application denied",
        charityId: charity.id,
      });
    } catch (error) {
      console.error("Charity denial error:", error);
      res.status(500).json({ error: "Failed to deny charity" });
    }
  });

  // Get tokens with anomalous BPS values (admin only)
  // Anomaly: charityBps + buybackBps + creatorBps != 10000
  app.get("/api/admin/tokens/anomalies", async (req, res) => {
    try {
      const adminSecret = req.headers["x-admin-secret"] as string;
      if (!isAdminAuthorized(adminSecret)) {
        return res.status(401).json({ error: "Unauthorized" });
      }

      const tokens = await storage.getLaunchedTokens();
      const anomalies = tokens.filter(t => {
        const charity = t.charityBps ?? 0;
        const buyback = t.buybackBps ?? 0;
        const creator = t.creatorBps ?? 0;
        const sum = charity + buyback + creator;
        return sum !== 10000;
      }).map(t => ({
        id: t.id,
        name: t.name,
        symbol: t.symbol,
        mintAddress: t.mintAddress,
        charityBps: t.charityBps,
        buybackBps: t.buybackBps,
        creatorBps: t.creatorBps,
        bpsSum: (t.charityBps ?? 0) + (t.buybackBps ?? 0) + (t.creatorBps ?? 0),
        launchedAt: t.launchedAt,
        isTest: t.isTest,
        anomalyAcknowledgedAt: t.anomalyAcknowledgedAt,
        anomalyNotes: t.anomalyNotes,
      }));

      res.json({
        anomalies,
        count: anomalies.length,
      });
    } catch (error) {
      console.error("Get token anomalies error:", error);
      res.status(500).json({ error: "Failed to fetch token anomalies" });
    }
  });

  // Acknowledge token anomaly (admin only)
  app.post("/api/admin/tokens/:id/acknowledge-anomaly", async (req, res) => {
    try {
      const adminSecret = req.headers["x-admin-secret"] as string;
      if (!isAdminAuthorized(adminSecret)) {
        return res.status(401).json({ error: "Unauthorized" });
      }

      const { notes } = req.body;
      const token = await storage.getLaunchedTokenByMint(req.params.id);
      if (!token) {
        return res.status(404).json({ error: "Token not found" });
      }

      await storage.updateLaunchedToken(token.id, {
        anomalyAcknowledgedAt: new Date(),
        anomalyNotes: notes || null,
      });

      await storage.createAuditLog({
        action: "TOKEN_ANOMALY_ACKNOWLEDGED",
        entityType: "token",
        entityId: token.id,
        details: JSON.stringify({ 
          name: token.name, 
          notes: notes || "No notes",
          charityBps: token.charityBps,
          buybackBps: token.buybackBps,
          creatorBps: token.creatorBps,
        }),
      });

      res.json({
        success: true,
        message: "Anomaly acknowledged",
        tokenId: token.id,
      });
    } catch (error) {
      console.error("Acknowledge anomaly error:", error);
      res.status(500).json({ error: "Failed to acknowledge anomaly" });
    }
  });

  // === TOKEN APPROVAL ENDPOINTS ===
  // Email-based charity approval retired: X-verified charity portal only (server/retired-routes.ts)
  registerRetiredCharityEmailRoutes(app);

  // === CHARITY PORTAL ENDPOINTS (X-verified approval) ===
  
  // Get token details for charity portal
  app.get("/api/charity-portal/token", async (req, res) => {
    try {
      const { mint, charity } = req.query;
      
      if (!mint || !charity) {
        return res.status(400).json({ error: "Missing token mint or charity ID" });
      }
      
      // Get the token
      const token = await storage.getLaunchedTokenByMint(mint as string);
      if (!token || token.isTest) { // test tokens are never public
        return res.status(404).json({ error: "Token not found" });
      }
      
      // Verify this token is for the specified charity
      if (token.charityId !== charity) {
        return res.status(404).json({ error: "Token not associated with this charity" });
      }
      
      // Get the charity details
      const charityData = await storage.getCharityById(charity as string);
      if (!charityData) {
        return res.status(404).json({ error: "Charity not found" });
      }
      
      res.json({
        id: token.id,
        name: token.name,
        symbol: token.symbol,
        mintAddress: token.mintAddress,
        imageUrl: token.imageUrl,
        creatorWallet: token.creatorWallet,
        launchedAt: token.launchedAt,
        charityName: charityData.name,
        charityTwitterHandle: charityData.twitterHandle || "",
        charityBps: token.charityBps || 7500,
        buybackBps: token.buybackBps || 500,
        creatorBps: token.creatorBps || 2000,
        charityApprovalStatus: token.charityApprovalStatus,
      });
    } catch (error) {
      console.error("Charity portal token fetch error:", error);
      res.status(500).json({ error: "Failed to fetch token details" });
    }
  });
  
  // Approve token via charity portal (requires X verification)
  app.post("/api/charity-portal/approve", async (req, res) => {
    try {
      const { tokenMint, charityId, note } = req.body;
      
      // User must be logged in
      if (!req.user) {
        return res.status(401).json({ error: "You must be logged in with X to approve tokens" });
      }
      
      const userTwitterHandle = (req.user as any).twitterUsername;
      if (!userTwitterHandle) {
        return res.status(401).json({ error: "X account not linked. Please login with X." });
      }
      
      // Get the token
      const token = await storage.getLaunchedTokenByMint(tokenMint);
      if (!token || token.isTest) { // test tokens are never public
        return res.status(404).json({ error: "Token not found" });
      }
      
      // Verify token is for the specified charity
      if (token.charityId !== charityId) {
        return res.status(400).json({ error: "Token not associated with this charity" });
      }
      
      // Get the charity
      const charity = await storage.getCharityById(charityId);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }
      
      // CRITICAL: Verify the user's X handle matches the charity's X handle
      const charityHandle = charity.twitterHandle?.replace("@", "").toLowerCase();
      const userHandle = userTwitterHandle.replace("@", "").toLowerCase();
      
      if (charityHandle !== userHandle) {
        return res.status(403).json({ 
          error: `X verification failed. You are signed in as @${userTwitterHandle}, but this token requires @${charity.twitterHandle}` 
        });
      }
      
      // Check if already reviewed
      if (token.charityApprovalStatus !== TOKEN_APPROVAL_STATUS.PENDING) {
        return res.status(400).json({ error: "This token has already been reviewed" });
      }
      
      // Approve the token
      const updated = await storage.updateTokenApprovalStatus(token.id, TOKEN_APPROVAL_STATUS.APPROVED, note);
      
      await storage.createAuditLog({
        action: "TOKEN_APPROVED_VIA_PORTAL",
        entityType: "token",
        entityId: token.id,
        details: JSON.stringify({ 
          charityId,
          charityName: charity.name,
          verifiedHandle: userTwitterHandle,
          tokenName: token.name,
          note,
        }),
      });
      
      console.log(`[Charity Portal] Token ${token.name} approved by @${userTwitterHandle} for ${charity.name}`);
      
      res.json({
        success: true,
        message: "Token officially endorsed",
        token: updated ? toPublicToken(updated) : null,
      });
    } catch (error) {
      console.error("Charity portal approval error:", error);
      res.status(500).json({ error: "Failed to approve token" });
    }
  });
  
  // Deny token via charity portal (requires X verification)
  app.post("/api/charity-portal/deny", async (req, res) => {
    try {
      const { tokenMint, charityId, reason } = req.body;
      
      // User must be logged in
      if (!req.user) {
        return res.status(401).json({ error: "You must be logged in with X to deny tokens" });
      }
      
      const userTwitterHandle = (req.user as any).twitterUsername;
      if (!userTwitterHandle) {
        return res.status(401).json({ error: "X account not linked. Please login with X." });
      }
      
      // Get the token
      const token = await storage.getLaunchedTokenByMint(tokenMint);
      if (!token || token.isTest) { // test tokens are never public
        return res.status(404).json({ error: "Token not found" });
      }
      
      // Verify token is for the specified charity
      if (token.charityId !== charityId) {
        return res.status(400).json({ error: "Token not associated with this charity" });
      }
      
      // Get the charity
      const charity = await storage.getCharityById(charityId);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }
      
      // CRITICAL: Verify the user's X handle matches the charity's X handle
      const charityHandle = charity.twitterHandle?.replace("@", "").toLowerCase();
      const userHandle = userTwitterHandle.replace("@", "").toLowerCase();
      
      if (charityHandle !== userHandle) {
        return res.status(403).json({ 
          error: `X verification failed. You are signed in as @${userTwitterHandle}, but this token requires @${charity.twitterHandle}` 
        });
      }
      
      // Check if already reviewed
      if (token.charityApprovalStatus !== TOKEN_APPROVAL_STATUS.PENDING) {
        return res.status(400).json({ error: "This token has already been reviewed" });
      }
      
      // Deny the token
      const updated = await storage.updateTokenApprovalStatus(token.id, TOKEN_APPROVAL_STATUS.DENIED, reason);
      
      await storage.createAuditLog({
        action: "TOKEN_DENIED_VIA_PORTAL",
        entityType: "token",
        entityId: token.id,
        details: JSON.stringify({ 
          charityId,
          charityName: charity.name,
          verifiedHandle: userTwitterHandle,
          tokenName: token.name,
          reason,
        }),
      });
      
      console.log(`[Charity Portal] Token ${token.name} denied by @${userTwitterHandle} for ${charity.name}`);
      
      res.json({
        success: true,
        message: "Token denied",
        token: updated ? toPublicToken(updated) : null,
      });
    } catch (error) {
      console.error("Charity portal denial error:", error);
      res.status(500).json({ error: "Failed to deny token" });
    }
  });
  
  // Admin: Get all tokens pending approval
  app.get("/api/admin/tokens/pending", async (req, res) => {
    try {
      const adminSecret = req.headers["x-admin-secret"] as string;
      if (!isAdminAuthorized(adminSecret)) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      
      const pendingTokens = await storage.getTokensPendingApproval();
      
      res.json({
        tokens: pendingTokens,
        total: pendingTokens.length,
      });
    } catch (error) {
      console.error("Get pending tokens error:", error);
      res.status(500).json({ error: "Failed to fetch pending tokens" });
    }
  });

  app.post("/api/admin/tokens/:mintAddress/approve", async (req, res) => {
    try {
      const adminSecret = req.headers["x-admin-secret"] as string;
      if (!isAdminAuthorized(adminSecret)) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      
      const { mintAddress } = req.params;
      const { note } = req.body;
      
      const token = await storage.getLaunchedTokenByMint(mintAddress);
      if (!token) {
        return res.status(404).json({ error: "Token not found" });
      }
      
      const updated = await storage.updateTokenApprovalStatus(
        token.id,
        "approved",
        note || "Approved by GoodBags admin"
      );
      
      await storage.createAuditLog({
        action: "admin_token_approved",
        entityType: "token",
        entityId: token.id,
        details: JSON.stringify({
          tokenName: token.name,
          charityName: token.charityName,
          mintAddress,
          note: note || "Approved by GoodBags admin",
        }),
      });
      
      console.log(`[Admin] Token ${token.name} approved for ${token.charityName}`);
      
      res.json({
        success: true,
        message: "Token approved",
        token: updated,
      });
    } catch (error) {
      console.error("Admin token approval error:", error);
      res.status(500).json({ error: "Failed to approve token" });
    }
  });

  // === CHANGE API ENDPOINTS ===
  // Search nonprofits via Change API (1.3M+ verified with Solana wallets)

  // Rate limited: 30 requests per minute
  app.get("/api/charities/change/search", rateLimitMiddleware(30), async (req, res) => {
    try {
      const query = req.query.q as string;
      const page = parseInt(req.query.page as string) || 1;
      const category = req.query.category as string | undefined;
      
      if (!query || query.length < 2) {
        return res.status(400).json({ 
          error: "Search query must be at least 2 characters" 
        });
      }

      // Check cache first to reduce API calls
      const cacheKey = `${query.toLowerCase()}_${page}_${category || "all"}`;
      const cached = getCachedSearch(cacheKey);
      if (cached) {
        return res.json(cached);
      }

      const results = await changeApi.searchNonprofits(query, {
        page,
        categories: category ? [category] : undefined,
      });

      console.log(`Change API search for "${query}": ${results.nonprofits.length} total results`);
      
      // Return all nonprofits with info about which have Solana addresses
      // Users can see all matches but can only select those with wallets
      // Political advocacy organizations are not listed (shared/excluded-organizations.ts)
      const nonprofitsWithSolanaInfo = withoutExcludedOrganizations(results.nonprofits).map(np => ({
        id: np.id,
        name: np.name,
        ein: np.ein,
        mission: np.mission,
        category: changeApi.mapChangeCategory(np.category),
        website: np.website,
        logoUrl: np.icon_url,
        solanaAddress: np.crypto?.solana_address || null,
        hasSolanaWallet: changeApi.hasValidSolanaWallet(np),
        location: np.city && np.state ? `${np.city}, ${np.state}` : null,
      }));
      
      const countWithSolana = nonprofitsWithSolanaInfo.filter(np => np.hasSolanaWallet).length;
      console.log(`After Solana check: ${countWithSolana} with wallets out of ${results.nonprofits.length}`);

      const response = {
        nonprofits: nonprofitsWithSolanaInfo,
        page: results.page || page,
        totalResults: results.nonprofits.length,
        totalWithSolana: countWithSolana,
        source: "change",
      };
      
      // Cache the response
      setCachedSearch(cacheKey, response);

      res.json(response);
    } catch (error) {
      console.error("Change API search error:", error);
      res.status(500).json({ error: "Failed to search nonprofits" });
    }
  });

  // Get single nonprofit by Change ID
  app.get("/api/charities/change/:id", async (req, res) => {
    try {
      const nonprofit = await changeApi.getNonprofitById(req.params.id);

      // Political advocacy organizations are not listed
      if (!nonprofit || isExcludedOrganization(nonprofit)) {
        return res.status(404).json({ error: "Nonprofit not found" });
      }

      if (!changeApi.hasValidSolanaWallet(nonprofit)) {
        return res.status(400).json({ 
          error: "This nonprofit does not have a Solana wallet configured" 
        });
      }

      res.json({
        id: nonprofit.id,
        name: nonprofit.name,
        ein: nonprofit.ein,
        mission: nonprofit.mission,
        category: changeApi.mapChangeCategory(nonprofit.category),
        website: nonprofit.website,
        email: nonprofit.email,
        logoUrl: nonprofit.icon_url,
        solanaAddress: nonprofit.crypto?.solana_address,
        location: nonprofit.city && nonprofit.state 
          ? `${nonprofit.city}, ${nonprofit.state}` 
          : null,
        socials: nonprofit.socials,
        displayImpact: nonprofit.display_impact,
        source: "change",
      });
    } catch (error) {
      console.error("Change API get error:", error);
      res.status(500).json({ error: "Failed to fetch nonprofit" });
    }
  });

  // === TOKEN ENDPOINTS ===

  // Check if Bags SDK is configured and test RPC connection
  app.get("/api/bags/status", async (req, res) => {
    const status: {
      configured: boolean;
      rpcConnected?: boolean;
      rpcError?: string;
      rpcUrl?: string;
    } = {
      configured: bagsSDK.isConfigured(),
    };
    
    // Optionally test RPC connection if ?test=true is passed
    if (req.query.test === 'true') {
      try {
        const connection = bagsSDK.getConnection();
        // Test RPC by getting the latest blockhash (lightweight operation)
        const blockHeight = await connection.getBlockHeight();
        status.rpcConnected = true;
        status.rpcUrl = process.env.SOLANA_RPC_URL ? 'custom' : 'default (mainnet-beta)';
        console.log(`[Bags Status] RPC check passed, block height: ${blockHeight}`);
      } catch (rpcError) {
        status.rpcConnected = false;
        // Don't echo the raw error publicly: it can include the RPC URL and its API key
        status.rpcError = "RPC check failed";
        console.error(`[Bags Status] RPC check failed:`, rpcError instanceof Error ? rpcError.message : rpcError);
      }
    }
    
    res.json(status);
  });

  // Diagnostic endpoint to test Bags.fm API connection directly
  app.get("/api/bags/diagnostic", async (req, res) => {
    // Admin only: the diagnostic echoes part of the Bags API key and raw upstream responses
    if (!isAdminAuthorized(req.headers["x-admin-secret"] as string)) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      console.log(`[Bags Diagnostic] Starting API connection test...`);
      const diagnostic = await bagsSDK.testBagsApiConnection();
      res.json(diagnostic);
    } catch (error) {
      console.error(`[Bags Diagnostic] Test failed:`, error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });
    }
  });

  // Step 1: Create token metadata on Bags.fm
  // Rate limited: 10 requests per minute (token launches are expensive operations)
  // No coin can be launched for a political advocacy organization (runs before the launch routes)
  registerLaunchExclusionGuard(app, {
    getLocalCharity: (id) => storage.getCharityById(id),
    getChangeNonprofit: (id) => changeApi.getNonprofitById(id),
  });

  // Permission from a charity before a coin is launched for it (server/launch-requests.ts).
  // The guard runs after the exclusion check: a launch that names a request uses its charity and coin.
  const launchRequestDeps = {
    rateLimit: rateLimitMiddleware(5),
    isAdminAuthorized,
    listLaunchRequests: () => storage.listLaunchRequests(),
    getCharityById: (id: string) => storage.getCharityById(id),
    getCharityByChangeId: (id: string) => storage.getCharityByChangeId(id),
    getChangeNonprofit: async (id: string) => {
      const np = await changeApi.getNonprofitById(id);
      return np && {
        id: np.id, name: np.name, ein: np.ein, mission: np.mission, website: np.website, email: np.email,
        category: changeApi.mapChangeCategory(np.category), hasSolanaWallet: changeApi.hasValidSolanaWallet(np),
      };
    },
    createCharity: (charity: Parameters<typeof storage.createCharity>[0]) => storage.createCharity(charity),
    updateCharityFields: (id: string, fields: Partial<Charity>) => storage.updateCharityFields(id, fields),
    createLaunchRequest: (request: Parameters<typeof storage.createLaunchRequest>[0]) => storage.createLaunchRequest(request),
    getLaunchRequestById: (id: string) => storage.getLaunchRequestById(id),
    getLaunchRequestByTokenHash: (hash: string) => storage.getLaunchRequestByTokenHash(hash),
    findPendingLaunchRequest: (q: Parameters<typeof storage.findPendingLaunchRequest>[0]) => storage.findPendingLaunchRequest(q),
    updateLaunchRequest: (id: string, fromStatus: string, fields: Parameters<typeof storage.updateLaunchRequest>[2]) => storage.updateLaunchRequest(id, fromStatus, fields),
    createAuditLog: (log: Parameters<typeof storage.createAuditLog>[0]) => storage.createAuditLog(log),
    sendPermissionEmail: (request: Parameters<typeof storage.createLaunchRequest>[0] & { charityEmail: string | null; expiresAt: Date }, reviewLink: string) =>
      sendLaunchPermissionRequestEmail({
        charityName: request.charityName,
        charityEmail: request.charityEmail!,
        creatorWallet: request.creatorWallet,
        creatorXHandle: request.creatorXHandle ?? null,
        coin: { name: request.name, symbol: request.symbol, description: request.description ?? null, imageUrl: request.imageUrl ?? null, initialBuyAmount: request.initialBuyAmount ?? "0" },
        splitLines: splitLines((request.donateCreatorPercent ?? 0) as DonationTier),
        splitIntro: SPLIT_COPY.intro,
        deployerNote: SPLIT_COPY.deployerNote,
        reviewLink,
        expiresAt: request.expiresAt,
      }),
    sendDecisionEmail: (request: { creatorEmail: string | null; charityName: string; name: string; symbol: string; status: string; decisionNote: string | null }, launchLink: string) =>
      sendLaunchRequestDecisionEmail({
        creatorEmail: request.creatorEmail!,
        charityName: request.charityName,
        coinName: request.name,
        coinSymbol: request.symbol,
        approved: request.status === "approved",
        note: request.decisionNote,
        launchLink,
      }),
  };
  registerLaunchRequestRoutes(app, launchRequestDeps);
  registerLaunchRequestGuard(app, launchRequestDeps);

  app.post("/api/tokens/prepare", rateLimitMiddleware(10), async (req, res) => {
    try {
      const validated = tokenLaunchRequestSchema.parse(req.body);
      
      let charityInfo: { 
        id: string; 
        name: string; 
        walletAddress: string; 
        twitterHandle?: string;
        payoutMethod?: string;
        source: string;
      };
      
      if (validated.charitySource === "change") {
        // Change API charity - verify the Solana address is provided and valid
        if (!validated.charitySolanaAddress || !isValidSolanaAddress(validated.charitySolanaAddress)) {
          return res.status(400).json({
            success: false,
            error: "Invalid Solana wallet address for selected charity",
          });
        }
        
        // SECURITY: Always verify with Change API - prevents wallet spoofing
        const verification = await verifyChangeCharityWallet(
          validated.charityId, 
          validated.charitySource, 
          validated.charitySolanaAddress
        );
        if (!verification.valid) {
          return res.status(400).json({
            success: false,
            error: verification.error || "Charity verification failed",
          });
        }
        const nonprofit = await changeApi.getNonprofitById(validated.charityId);
        charityInfo = {
          id: validated.charityId,
          name: nonprofit?.name || "Unknown Charity",
          walletAddress: verification.walletAddress!,
          source: "change",
        };
      } else {
        // Local charity - look up from database
        let charity: Charity | undefined = await storage.getCharityById(validated.charityId);
        if (!charity) {
          charity = await storage.getDefaultCharity();
        }
        if (!charity) {
          return res.status(400).json({
            success: false,
            error: "No charity selected and no default available",
          });
        }

        // SECURITY: Enforce only approved/verified charities can be used for launches
        if (charity.status !== CHARITY_STATUS.APPROVED) {
          return res.status(400).json({
            success: false,
            error: "Selected charity has not been verified. Please choose an approved charity.",
          });
        }

        // Only charities that completed onboarding can be chosen for a coin (same rule as the launch form)
        if (!isCharityOnboarded(charity)) {
          return res.status(400).json({
            success: false,
            error: "This charity hasn't completed onboarding on GoodBags yet, so a coin can't be launched for it.",
          });
        }
        
        // Charities need either a valid wallet address OR a Twitter handle for Bags.fm payout
        const hasValidWallet = charity.walletAddress && isValidSolanaAddress(charity.walletAddress);
        const hasTwitterPayout = charity.twitterHandle && charity.payoutMethod === "twitter";
        
        if (!hasValidWallet && !hasTwitterPayout) {
          return res.status(400).json({
            success: false,
            error: "Selected charity does not have a valid payout method (wallet or Twitter handle)",
          });
        }
        
        charityInfo = {
          id: charity.id,
          name: charity.name,
          walletAddress: charity.walletAddress || `twitter:@${charity.twitterHandle}`,
          twitterHandle: charity.twitterHandle || undefined,
          payoutMethod: charity.payoutMethod || (hasValidWallet ? "wallet" : "twitter"),
          source: "local",
        };
      }

      // Check if Bags SDK is configured
      if (!bagsSDK.isConfigured()) {
        // Return mock data for development
        const mockMintAddress = `mock${randomUUID().replace(/-/g, "").slice(0, 40)}`;
        return res.json({
          success: true,
          mock: true,
          tokenMint: mockMintAddress,
          metadataUrl: `https://example.com/metadata/${mockMintAddress}`,
          charity: charityInfo,
        });
      }

      // Create token info using Bags SDK
      const tokenInfo = await bagsSDK.createTokenInfoAndMetadata({
        name: validated.name,
        symbol: validated.symbol,
        description: validated.description,
        imageUrl: validated.imageUrl,
        creatorWallet: validated.creatorWallet,
      });

      res.json({
        success: true,
        mock: false,
        tokenMint: tokenInfo.tokenMint,
        metadataUrl: tokenInfo.metadataUrl,
        charity: charityInfo,
      });
    } catch (error) {
      console.error("Token prepare error:", error);
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: error.errors.map(e => e.message).join(", "),
        });
      } else if (error instanceof BagsApiError) {
        // Use user-friendly message from BagsApiError
        const statusCode = error.code === 429 ? 429 : 
                          (error.code === 401 || error.code === 403) ? 503 :
                          error.retryable ? 503 : 500;
        res.status(statusCode).json({
          success: false,
          error: error.userMessage,
          code: error.code,
          retryable: error.retryable,
        });
      } else {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : "Failed to prepare token",
        });
      }
    }
  });

  // Step 2: Create fee share config and get transactions to sign
  // Rate limited: 10 requests per minute
  app.post("/api/tokens/config", rateLimitMiddleware(10), async (req, res) => {
    try {
      const { tokenMint, creatorWallet, charityId, charitySource, charitySolanaAddress, donateCreatorPercent, donateCreatorShare } = req.body;

      if (!tokenMint || !creatorWallet || !charityId) {
        return res.status(400).json({
          success: false,
          error: "tokenMint, creatorWallet, and charityId are required",
        });
      }

      // The creator's chosen tier is written into the on-chain fee split
      const donationTier = resolveDonationTier(donateCreatorPercent, donateCreatorShare);
      if (donationTier === null) {
        return res.status(400).json({
          success: false,
          error: "donateCreatorPercent must be 0, 25, 50, 75, or 100",
        });
      }

      // Check if this is a mock token (from dev mode when Bags SDK not configured)
      const isMockToken = tokenMint.startsWith("mock");

      // Validate address formats using strict Solana validation (skip for mock tokens)
      if (!isMockToken && !isValidSolanaAddress(tokenMint)) {
        const tokenMintStr = String(tokenMint || '');
        // Log with character codes to detect invisible/special characters
        const charCodes = tokenMintStr.slice(0, 50).split('').map(c => c.charCodeAt(0)).join(',');
        console.error(`Invalid tokenMint received in /api/tokens/config:`);
        console.error(`  Value: "${tokenMintStr.slice(0, 60)}${tokenMintStr.length > 60 ? '...' : ''}"`);
        console.error(`  Length: ${tokenMintStr.length}, Type: ${typeof tokenMint}`);
        console.error(`  First 50 char codes: [${charCodes}]`);
        console.error(`  Matches base58 regex: ${/^[1-9A-HJ-NP-Za-km-z]+$/.test(tokenMintStr)}`);
        console.error(`  Matches length 32-44: ${tokenMintStr.length >= 32 && tokenMintStr.length <= 44}`);
        return res.status(400).json({
          success: false,
          error: "Invalid token mint address format",
        });
      }
      if (!isValidSolanaAddress(creatorWallet)) {
        return res.status(400).json({
          success: false,
          error: "Invalid creator wallet address format",
        });
      }

      let charityWallet: string | undefined;
      let charityTwitterHandle: string | undefined;
      let payoutMethod: "wallet" | "twitter" = "wallet";
      
      if (charitySource === "change") {
        // Change API charity - validate the provided Solana address
        if (!charitySolanaAddress || !isValidSolanaAddress(charitySolanaAddress)) {
          return res.status(400).json({
            success: false,
            error: "Invalid Solana wallet address for Change charity",
          });
        }
        
        // SECURITY: Verify with Change API - do NOT skip verification
        const verification = await verifyChangeCharityWallet(
          charityId, 
          charitySource, 
          charitySolanaAddress
        );
        if (!verification.valid) {
          return res.status(400).json({
            success: false,
            error: verification.error || "Charity wallet verification failed",
          });
        }
        
        charityWallet = verification.walletAddress!;
        payoutMethod = "wallet";
      } else {
        // Local charity - look up from database
        const charity = await storage.getCharityById(charityId);
        if (!charity) {
          return res.status(400).json({
            success: false,
            error: "Invalid charity ID - charity not found",
          });
        }

        // SECURITY: Enforce only approved/verified charities can be used
        if (charity.status !== CHARITY_STATUS.APPROVED) {
          return res.status(400).json({
            success: false,
            error: "Selected charity has not been verified. Please choose an approved charity.",
          });
        }

        // Only charities that completed onboarding can be chosen for a coin (same rule as the launch form)
        if (!isCharityOnboarded(charity)) {
          return res.status(400).json({
            success: false,
            error: "This charity hasn't completed onboarding on GoodBags yet, so a coin can't be launched for it.",
          });
        }
        
        // Determine payout method based on charity configuration
        const charityPayoutMethod = (charity.payoutMethod as "wallet" | "twitter") || "wallet";
        
        if (charityPayoutMethod === "twitter" && charity.twitterHandle) {
          // Use Bags.fm X account claim system
          charityTwitterHandle = charity.twitterHandle;
          payoutMethod = "twitter";
        } else if (charity.walletAddress && isValidSolanaAddress(charity.walletAddress)) {
          // Direct wallet payout
          charityWallet = charity.walletAddress;
          payoutMethod = "wallet";
        } else {
          return res.status(400).json({
            success: false,
            error: "Selected charity does not have a valid payout method configured",
          });
        }
      }

      if (!bagsSDK.isConfigured()) {
        // Return mock data
        return res.json({
          success: true,
          mock: true,
          configKey: `config${randomUUID().replace(/-/g, "").slice(0, 40)}`,
          transactions: [],
        });
      }

      const config = await bagsSDK.createFeeShareConfig({
        tokenMint,
        creatorWallet,
        charityWallet,
        charityTwitterHandle,
        payoutMethod,
        donateCreatorPercent: donationTier,
      });

      res.json({
        success: true,
        mock: false,
        configKey: config.configKey,
        transactions: config.transactions,
        charityBps: config.charityBps,
        buybackBps: config.buybackBps,
        creatorBps: config.creatorBps,
      });
    } catch (error) {
      console.error("Config creation error:", error);
      if (error instanceof BagsApiError) {
        const statusCode = error.code === 429 ? 429 : 
                          (error.code === 401 || error.code === 403) ? 503 :
                          error.retryable ? 503 : 500;
        res.status(statusCode).json({
          success: false,
          error: error.userMessage,
          code: error.code,
          retryable: error.retryable,
        });
      } else {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : "Failed to create config",
        });
      }
    }
  });

  // Step 3: Create launch transaction
  app.post("/api/tokens/launch-tx", async (req, res) => {
    try {
      const { tokenMint, metadataUrl, configKey, creatorWallet, initialBuyAmountSol } = req.body;
      
      if (!tokenMint || !metadataUrl || !configKey || !creatorWallet) {
        return res.status(400).json({
          success: false,
          error: "tokenMint, metadataUrl, configKey, and creatorWallet are required",
        });
      }

      if (!bagsSDK.isConfigured()) {
        // Return mock data
        return res.json({
          success: true,
          mock: true,
          transaction: null,
        });
      }

      const initialBuyLamports = bagsSDK.lamportsFromSol(parseFloat(initialBuyAmountSol) || 0);
      const launchTx = await bagsSDK.createLaunchTransaction(
        tokenMint,
        metadataUrl,
        configKey,
        creatorWallet,
        initialBuyLamports
      );

      res.json({
        success: true,
        mock: false,
        transaction: launchTx.transaction,
      });
    } catch (error) {
      console.error("Launch transaction error:", error);
      if (error instanceof BagsApiError) {
        const statusCode = error.code === 429 ? 429 : 
                          (error.code === 401 || error.code === 403) ? 503 :
                          error.retryable ? 503 : 500;
        res.status(statusCode).json({
          success: false,
          error: error.userMessage,
          code: error.code,
          retryable: error.retryable,
        });
      } else {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : "Failed to create launch transaction",
        });
      }
    }
  });
  
  // Pre-sign diagnostics: decode and simulate a launch transaction before the wallet signs it.
  // Read only, never signs or sends (server/launch-tx-check.ts)
  registerTxCheckRoute(app, { rateLimit: rateLimitMiddleware(30), getConnection: bagsSDK.getConnection });

  // Step 4: Record successful launch after client broadcasts transaction
  // Rate limited: 10 requests per minute
  // Test launch: dry run that validates and previews a launch, with no Bags call,
  // no transaction and nothing stored (server/test-launch.ts)
  registerTestLaunchRoute(app, {
    rateLimit: rateLimitMiddleware(20),
    resolveCharity: async ({ charityId, charitySource, charitySolanaAddress }) => {
      if (charitySource === "change") {
        const verification = await verifyChangeCharityWallet(charityId, charitySource, charitySolanaAddress ?? undefined);
        if (!verification.valid) {
          return { ok: false, error: verification.error || "Charity verification failed" };
        }
        const nonprofit = await changeApi.getNonprofitById(charityId).catch(() => null);
        return { ok: true, charity: { id: charityId, name: nonprofit?.name || "Charity", source: "change" } };
      }

      // Same rules as a real launch; the seeded list stands in if the database is unavailable
      let charity: Pick<Charity, "id" | "name" | "status" | "walletAddress" | "twitterHandle" | "xHandleVerified" | "payoutMethod"> | undefined;
      try {
        charity = await storage.getCharityById(charityId);
      } catch (error) {
        console.error("Test launch: charity lookup failed, using the seeded list:", error instanceof Error ? error.message : error);
        charity = seedPublicCharities().find((c) => c.id === charityId);
      }
      if (!charity) {
        return { ok: false, error: "Charity not found" };
      }
      if (charity.status !== CHARITY_STATUS.APPROVED) {
        return { ok: false, error: "Selected charity has not been verified. Please choose an approved charity." };
      }
      if (!isCharityOnboarded(charity)) {
        return { ok: false, error: "This charity hasn't completed onboarding on GoodBags yet, so a coin can't be launched for it." };
      }
      const hasValidWallet = !!charity.walletAddress && isValidSolanaAddress(charity.walletAddress);
      const hasTwitterPayout = !!charity.twitterHandle && charity.payoutMethod === "twitter";
      if (!hasValidWallet && !hasTwitterPayout) {
        return { ok: false, error: "Selected charity does not have a valid payout method (wallet or Twitter handle)" };
      }
      return { ok: true, charity: { id: charity.id, name: charity.name, source: "local" } };
    },
  });

  app.post("/api/tokens/launch", rateLimitMiddleware(10), async (req, res) => {
    try {
      const validated = tokenLaunchRequestSchema.parse(req.body);
      const { mintAddress, transactionSignature } = req.body;

      // Test launches use POST /api/tokens/test-launch, which stores nothing
      if (validated.isTest) {
        return res.status(400).json({
          success: false,
          error: "Test launches use /api/tokens/test-launch and are never recorded.",
        });
      }
      
      if (!mintAddress) {
        return res.status(400).json({
          success: false,
          error: "mintAddress is required",
        });
      }
      
      // Get the selected charity - handle both Change API and local charities
      let charityInfo: { 
        id: string; 
        name: string; 
        walletAddress: string | null; 
        email: string | null; 
        website: string | null;
        twitter: string | null;
        facebook: string | null;
        source: string 
      };
      
      if (validated.charitySource === "change") {
        // SECURITY: Verify Change API charity wallet address
        const verification = await verifyChangeCharityWallet(
          validated.charityId, 
          validated.charitySource, 
          validated.charitySolanaAddress ?? undefined
        );
        if (!verification.valid) {
          return res.status(400).json({
            success: false,
            error: verification.error || "Charity verification failed",
          });
        }
        
        const nonprofit = await changeApi.getNonprofitById(validated.charityId);
        // Extract social links from Change API response
        const socials = nonprofit?.socials as { twitter?: string; facebook?: string } | undefined;
        charityInfo = {
          id: validated.charityId,
          name: nonprofit?.name || "Unknown Charity",
          walletAddress: verification.walletAddress || null,
          email: null, // Change API doesn't provide email
          website: nonprofit?.website || null,
          twitter: socials?.twitter || null,
          facebook: socials?.facebook || null,
          source: "change",
        };
      } else {
        // Local charity - look up from database
        let charity: Charity | undefined = await storage.getCharityById(validated.charityId);
        if (!charity) {
          charity = await storage.getDefaultCharity();
        }
        if (!charity) {
          return res.status(400).json({
            success: false,
            error: "No charity selected and no default available",
          });
        }
        
        // SECURITY: Enforce only approved/verified charities can be used for launches
        if (charity.status !== CHARITY_STATUS.APPROVED) {
          return res.status(400).json({
            success: false,
            error: "Selected charity has not been verified. Please choose an approved charity.",
          });
        }

        // Only charities that completed onboarding can be chosen for a coin (same rule as the launch form)
        if (!isCharityOnboarded(charity)) {
          return res.status(400).json({
            success: false,
            error: "This charity hasn't completed onboarding on GoodBags yet, so a coin can't be launched for it.",
          });
        }
        
        // Charities need either a valid wallet address OR a Twitter handle for Bags.fm payout
        const hasValidWallet = charity.walletAddress && isValidSolanaAddress(charity.walletAddress);
        const hasTwitterPayout = charity.twitterHandle && charity.payoutMethod === "twitter";
        
        if (!hasValidWallet && !hasTwitterPayout) {
          return res.status(400).json({
            success: false,
            error: "Selected charity does not have a valid payout method (wallet or Twitter handle)",
          });
        }
        
        charityInfo = {
          id: charity.id,
          name: charity.name,
          walletAddress: charity.walletAddress || `twitter:@${charity.twitterHandle}`,
          email: charity.email || null,
          website: charity.website || null,
          twitter: charity.twitterHandle || null,
          facebook: null, // Local charities don't store facebook
          source: "local",
        };
      }
      
      // Calculate fees based on creator donation percentage
      const initialBuy = parseFloat(validated.initialBuyAmount) || 0;
      
      // Support both new donateCreatorPercent (0-100) and legacy donateCreatorShare (boolean)
      const donationTier = resolveDonationTier(validated.donateCreatorPercent, validated.donateCreatorShare);
      if (donationTier === null) {
        return res.status(400).json({
          success: false,
          error: "donateCreatorPercent must be 0, 25, 50, 75, or 100",
        });
      }

      // Test launches are rejected above (they use /api/tokens/test-launch), so this is always a real launch
      const isTestLaunch = false;

      // Same shared split used to build the on-chain fee config in /api/tokens/config
      let { charityBps, buybackBps, creatorBps } = computeFeeSplit(donationTier);

      // Store exactly the split written on-chain: read it back from the token's fee config
      if (!isTestLaunch) {
        try {
          const onChain = await readOnChainSplit(mintAddress, validated.creatorWallet);
          if (onChain) {
            if (onChain.charityBps !== charityBps || onChain.buybackBps !== buybackBps || onChain.creatorBps !== creatorBps) {
              console.warn(`On-chain fee split for ${mintAddress} differs from requested tier ${donationTier}; storing on-chain split`);
            }
            ({ charityBps, buybackBps, creatorBps } = onChain);
          } else {
            console.warn(`No on-chain fee config found for ${mintAddress}; storing split for tier ${donationTier}`);
          }
        } catch (error) {
          console.error(`Could not read on-chain fee config for ${mintAddress}; storing split for tier ${donationTier}:`, error);
        }
      }
      const storedTier = deriveTierFromBps(charityBps, buybackBps, creatorBps);

      // Calculate actual fee amounts based on BPS (for the 1% royalty stream)
      const charityDonation = (initialBuy * (charityBps / 10000) / 100).toFixed(9);
      const platformFee = (initialBuy * (buybackBps / 10000) / 100).toFixed(9);
      
      // A launch from an approved launch request: claim the request once (so it can't be reused);
      // the charity approved this coin, so it is endorsed ("Official") from the start
      const launchRequest = res.locals.launchRequest as import("@shared/schema").LaunchRequest | undefined;
      if (launchRequest && !(await claimLaunchRequest(launchRequestDeps, launchRequest, mintAddress))) {
        return res.status(409).json({ success: false, error: "This launch request has already been used to launch a coin." });
      }

      // Create the token record with charity approval tracking and fee split
      const token = await storage.createLaunchedToken({
        name: validated.name,
        symbol: validated.symbol,
        description: validated.description || null,
        imageUrl: validated.imageUrl || null,
        mintAddress: mintAddress,
        creatorWallet: validated.creatorWallet,
        charityId: charityInfo.id,
        // Charity approval tracking
        charityApprovalStatus: launchRequest ? TOKEN_APPROVAL_STATUS.APPROVED : isTestLaunch ? "not_applicable" : "pending", // Test tokens don't need approval
        charityApprovalNote: launchRequest?.decisionNote ?? null,
        charityRespondedAt: launchRequest?.decidedAt ?? null,
        charityName: charityInfo.name,
        charityEmail: charityInfo.email,
        charityWebsite: charityInfo.website,
        charityTwitter: charityInfo.twitter,
        charityFacebook: charityInfo.facebook,
        charityNotifiedAt: isTestLaunch ? null : (charityInfo.email ? new Date() : null), // Don't notify for test tokens
        // Financial tracking
        initialBuyAmount: validated.initialBuyAmount,
        charityDonated: charityDonation,
        platformFeeCollected: platformFee,
        tradingVolume: validated.initialBuyAmount,
        transactionSignature: transactionSignature || `tx${randomUUID().replace(/-/g, "")}`,
        // Test mode flag
        isTest: isTestLaunch,
        // Per-token fee split (new fields)
        charityBps,
        buybackBps,
        creatorBps,
        donateCreatorPercent: storedTier,
        donateCreatorShare: creatorBps < CREATOR_FEE_BPS, // Legacy boolean field (true if any % donated)
      });

      // Log the launch with fee split info
      await storage.createAuditLog({
        action: isTestLaunch ? "TEST_TOKEN_LAUNCHED" : "TOKEN_LAUNCHED",
        entityType: "token",
        entityId: token.id,
        actorWallet: validated.creatorWallet,
        details: JSON.stringify({ 
          name: validated.name, 
          charityId: charityInfo.id, 
          charityName: charityInfo.name,
          charitySource: charityInfo.source,
          initialBuy,
          isTest: isTestLaunch,
          feeSplit: { charityBps, buybackBps, creatorBps, donateCreatorPercent: storedTier },
        }),
      });
      
      // Record the donation if there was an initial buy and charity has a wallet (skip for test tokens)
      if (initialBuy > 0 && charityInfo.walletAddress && !isTestLaunch) {
        await storage.createDonation({
          tokenMint: mintAddress,
          amount: charityDonation,
          charityWallet: charityInfo.walletAddress,
          transactionSignature: `donation${randomUUID().replace(/-/g, "")}`,
        });
      }
      
      if (launchRequest) {
        await storage.createAuditLog({
          action: "TOKEN_APPROVED_BY_CHARITY",
          entityType: "token",
          entityId: token.id,
          details: JSON.stringify({ via: "launch_request", launchRequestId: launchRequest.id, charityId: charityInfo.id }),
        });
      }

      // Send email notification to charity (only for real launches with email; a coin the
      // charity approved through a launch request needs no further approval)
      let emailSent = false;
      if (!isTestLaunch && charityInfo.email && !launchRequest) {
        const approvalLink = generateApprovalLink(mintAddress, charityInfo.id);
        const emailResult = await sendCharityApprovalEmail({
          charityName: charityInfo.name,
          charityEmail: charityInfo.email,
          tokenName: validated.name,
          tokenSymbol: validated.symbol,
          tokenMintAddress: mintAddress,
          creatorWallet: validated.creatorWallet,
          approvalLink,
        });
        emailSent = emailResult.success;
        
        if (!emailResult.success) {
          console.warn(`[TokenLaunch] Failed to send charity notification email: ${emailResult.error}`);
          // Log the failure but don't fail the launch
          await storage.createAuditLog({
            action: "CHARITY_EMAIL_FAILED",
            entityType: "token",
            entityId: token.id,
            actorWallet: validated.creatorWallet,
            details: JSON.stringify({
              charityId: charityInfo.id,
              charityEmail: charityInfo.email,
              error: emailResult.error,
            }),
          });
        } else {
          console.log(`[TokenLaunch] Sent charity approval email to ${charityInfo.email}`);
        }
      }
      
      res.json({
        success: true,
        isTest: isTestLaunch,
        token: {
          id: token.id,
          name: token.name,
          symbol: token.symbol,
          mintAddress: token.mintAddress,
          transactionSignature: token.transactionSignature,
        },
        charity: {
          id: charityInfo.id,
          name: charityInfo.name,
          source: charityInfo.source,
          hasWallet: !!charityInfo.walletAddress,
          hasEmail: !!charityInfo.email,
          emailSent,
        },
      });
    } catch (error) {
      console.error("Token launch error:", error);
      if (error instanceof z.ZodError) {
        res.status(400).json({
          success: false,
          error: error.errors.map(e => e.message).join(", "),
        });
      } else if (error instanceof BagsApiError) {
        // Use user-friendly message from BagsApiError
        // Map error codes to appropriate HTTP status:
        // - 401/403: 503 (service unavailable - auth/permission issue)
        // - 429: 429 (rate limited)
        // - 408/5xx/unknown: 503 (service unavailable - transient)
        let statusCode: number;
        if (error.code === 429) {
          statusCode = 429;
        } else if (error.code === 401 || error.code === 403) {
          statusCode = 503;
        } else if (error.retryable) {
          statusCode = 503; // Transient errors
        } else {
          statusCode = 500;
        }
        res.status(statusCode).json({
          success: false,
          error: error.userMessage,
          code: error.code,
          retryable: error.retryable,
        });
      } else {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : "Failed to launch token",
        });
      }
    }
  });
  
  // Get all launched tokens
  app.get("/api/tokens", async (req, res) => {
    try {
      const tokens = withoutTestTokens(await storage.getLaunchedTokens());
      res.json(tokens.map(toPublicToken));
    } catch (error) {
      console.error("Get tokens error:", error);
      res.status(500).json({ error: "Failed to fetch tokens" });
    }
  });

  // Search token names to check if already used (for Bags.fm duplicate detection)
  app.get("/api/tokens/search/name", rateLimitMiddleware(30), async (req, res) => {
    try {
      const query = req.query.q as string;
      if (!query || query.length < 2) {
        return res.json({ 
          local: [], 
          external: [],
          hasExternalSearch: false
        });
      }

      // Search local database for tokens launched via GoodBags
      const localResults = await storage.searchTokensByName(query);

      // Check for Solana Tracker API key for external search
      const solanaTrackerKey = process.env.SOLANA_TRACKER_API_KEY;
      let externalResults: { name: string; symbol: string; mintAddress: string; launchpad?: string }[] = [];
      let hasExternalSearch = false;

      if (solanaTrackerKey) {
        hasExternalSearch = true;
        try {
          // Search Solana Tracker for Bags.fm tokens specifically
          const searchUrl = new URL("https://data.solanatracker.io/search");
          searchUrl.searchParams.set("query", query);
          searchUrl.searchParams.set("launchpad", "bags");
          searchUrl.searchParams.set("limit", "20");
          searchUrl.searchParams.set("sortBy", "createdAt");
          searchUrl.searchParams.set("sortOrder", "desc");

          const response = await fetch(searchUrl.toString(), {
            headers: {
              "x-api-key": solanaTrackerKey,
            },
          });

          if (response.ok) {
            const data = await response.json();
            if (data.status === "success" && Array.isArray(data.data)) {
              externalResults = data.data.map((token: any) => ({
                name: token.name || "",
                symbol: token.symbol || "",
                mintAddress: token.mint || "",
                launchpad: token.launchpad?.name || "bags",
              }));
            }
          }
        } catch (extError) {
          console.error("External token search error:", extError);
          // Continue with local results only
        }
      }

      res.json({
        local: localResults,
        external: externalResults,
        hasExternalSearch,
      });
    } catch (error) {
      console.error("Token name search error:", error);
      res.status(500).json({ error: "Failed to search tokens" });
    }
  });
  
  // Get dashboard data
  app.get("/api/dashboard", async (req, res) => {
    try {
      const [tokens, donations, stats] = await Promise.all([
        storage.getLaunchedTokens(),
        storage.getDonations(),
        storage.getDashboardStats(),
      ]);
      
      res.json({
        tokens: withoutTestTokens(tokens).map(toPublicToken),
        donations,
        stats,
      });
    } catch (error) {
      console.error("Dashboard error:", error);
      res.status(500).json({ error: "Failed to fetch dashboard data" });
    }
  });
  
  // Charity share of each live token's Bags.fm fees (lifetime fees x on-chain charity BPS).
  // Never returns 500: failures come back as available: false so the UI can say so.
  app.get("/api/charity-share", async (_req, res) => {
    try {
      const tokens = withoutTestTokens(await storage.getLaunchedTokens());
      const shares = await Promise.all(
        tokens.map((t) => getTokenCharityShare(t.mintAddress, t.creatorWallet))
      );
      res.json({
        available: true,
        tokens: shares.map((share, i) => ({
          ...share,
          charityId: tokens[i].charityId,
          symbol: tokens[i].symbol,
          name: tokens[i].name,
        })),
      });
    } catch (error) {
      console.error("Charity share error:", error);
      res.json({ available: false, tokens: [] });
    }
  });

  // Get donations
  app.get("/api/donations", async (req, res) => {
    try {
      const donations = await storage.getDonations();
      res.json(donations);
    } catch (error) {
      console.error("Get donations error:", error);
      res.status(500).json({ error: "Failed to fetch donations" });
    }
  });

  // Get tokens by creator wallet
  app.get("/api/tokens/creator/:wallet", async (req, res) => {
    try {
      const { wallet } = req.params;
      // Test tokens (from before test launches stopped being stored) are never public
      const tokens = withoutTestTokens(await storage.getTokensByCreator(wallet));
      res.json(tokens.map(toPublicToken));
    } catch (error) {
      console.error("Get creator tokens error:", error);
      res.status(500).json({ error: "Failed to fetch creator tokens" });
    }
  });

  // Get token impact data
  app.get("/api/tokens/:mint/impact", async (req, res) => {
    try {
      const { mint } = req.params;
      const token = await storage.getLaunchedTokenByMint(mint);
      
      if (!token || token.isTest) { // test tokens are never public
        return res.status(404).json({ error: "Token not found" });
      }

      const impact = await storage.getTokenImpact(mint);
      
      // Get the charity for this token
      let charity: Charity | undefined;
      if (token.charityId) {
        charity = await storage.getCharityById(token.charityId);
      }
      if (!charity) {
        charity = await storage.getDefaultCharity();
      }
      
      // Use per-token stored BPS values for historical accuracy
      // Convert BPS to percentage (divide by 10000 to get fraction of 1% royalty)
      const tokenCharityPct = (token.charityBps ?? CHARITY_FEE_BPS) / 100;
      const tokenBuybackPct = (token.buybackBps ?? BUYBACK_FEE_BPS) / 100;
      const tokenCreatorPct = (token.creatorBps ?? CREATOR_FEE_BPS) / 100;

      // Who endorsed an approved coin, from the approval audit log: the charity itself,
      // or the GoodBags team on its behalf. null if unknown or the lookup fails.
      const publicCharity = charity ? toPublicCharity(charity) : null;

      let endorsedBy: "charity" | "goodbags_team" | null = null;
      if (token.charityApprovalStatus === TOKEN_APPROVAL_STATUS.APPROVED) {
        try {
          const action = await storage.getLatestTokenApprovalAction(token.id);
          endorsedBy = action === "admin_token_approved" ? "goodbags_team" : action ? "charity" : null;
        } catch (error) {
          console.error(`Endorsement lookup failed for ${mint}:`, error);
        }
      }
      
      res.json({
        endorsedBy,
        // Shared allowlist serializer (no charity email or admin notes)
        token: toPublicToken(token),
        impact: impact || {
          totalDonated: "0",
          donationCount: 0,
          recentDonations: [],
        },
        charityInfo: publicCharity ? {
          id: publicCharity.id,
          name: publicCharity.name,
          wallet: publicCharity.walletAddress,
          category: publicCharity.category,
          status: publicCharity.status,
          onboarded: publicCharity.onboarded,
          // Per-token fee percentages (as % of total trade volume)
          feePercentage: tokenCharityPct / 100, // Convert from "75" to "0.75"
          buybackFeePercentage: tokenBuybackPct / 100,
          creatorFeePercentage: tokenCreatorPct / 100,
        } : null,
      });
    } catch (error) {
      console.error("Get token impact error:", error);
      res.status(500).json({ error: "Failed to fetch token impact" });
    }
  });

  // Get creator impact summary (all tokens for a wallet)
  app.get("/api/creator/:wallet/impact", async (req, res) => {
    try {
      const { wallet } = req.params;
      // Public creator totals exclude test-mode tokens
      const tokens = withoutTestTokens(await storage.getTokensByCreator(wallet));
      
      let totalDonated = 0;
      let totalDonationCount = 0;
      const tokenImpacts = [];
      const charitiesMap = new Map<string, Charity>();

      for (const token of tokens) {
        const impact = await storage.getTokenImpact(token.mintAddress);
        
        // Get charity info for this token
        let charity: Charity | undefined;
        if (token.charityId) {
          if (charitiesMap.has(token.charityId)) {
            charity = charitiesMap.get(token.charityId);
          } else {
            charity = await storage.getCharityById(token.charityId);
            if (charity) charitiesMap.set(token.charityId, charity);
          }
        }
        
        if (impact) {
          totalDonated += parseFloat(impact.totalDonated);
          totalDonationCount += impact.donationCount;
          tokenImpacts.push({
            token: {
              id: token.id,
              name: token.name,
              symbol: token.symbol,
              mintAddress: token.mintAddress,
              imageUrl: token.imageUrl,
            },
            charity: charity ? {
              id: charity.id,
              name: charity.name,
              category: charity.category,
            } : null,
            donated: impact.totalDonated,
            donationCount: impact.donationCount,
          });
        }
      }

      // Same live figures as the home page: charity share earned and verified on-chain fee claims.
      // getTokenCharityShare never throws; a total is null if any token's data is unavailable.
      const liveTokens = tokens.filter((t) => isValidTxSignature(t.transactionSignature));
      const shares = await Promise.all(
        liveTokens.map((t) => getTokenCharityShare(t.mintAddress, t.creatorWallet))
      );
      const shareByMint = new Map(shares.map((share) => [share.mint, share]));
      const toSol = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(9);
      const claimsLamports = (claims: { amountLamports: string }[]) =>
        claims.reduce((sum, c) => sum + BigInt(c.amountLamports), BigInt(0));
      const earnedAvailable = shares.every((share) => share.available);
      const claimsAvailable = shares.every((share) => share.claimsAvailable);
      const earnedLamports = shares.reduce((sum, share) => sum + BigInt(share.charityEarnedLamports ?? "0"), BigInt(0));
      const claimedLamports = shares.reduce((sum, share) => sum + claimsLamports(share.claims), BigInt(0));

      res.json({
        creatorWallet: wallet,
        totalTokens: tokens.length,
        totalDonated: totalDonated.toFixed(9),
        totalDonationCount,
        charityShareEarnedSol: earnedAvailable ? toSol(earnedLamports) : null,
        verifiedClaimsSol: claimsAvailable ? toSol(claimedLamports) : null,
        verifiedClaimCount: claimsAvailable ? shares.reduce((n, share) => n + share.claims.length, 0) : null,
        tokens: tokenImpacts.map((impact) => {
          const share = shareByMint.get(impact.token.mintAddress);
          return {
            ...impact,
            charityShareEarnedSol: share?.available ? toSol(BigInt(share.charityEarnedLamports ?? "0")) : null,
            verifiedClaimsSol: share?.claimsAvailable ? toSol(claimsLamports(share.claims)) : null,
          };
        }),
        charities: Array.from(charitiesMap.values()).map(c => ({
          id: c.id,
          name: c.name,
          category: c.category,
          wallet: c.walletAddress,
        })),
        certified: earnedLamports >= BigInt(1_000_000) || claimedLamports >= BigInt(1_000_000),
      });
    } catch (error) {
      console.error("Get creator impact error:", error);
      res.status(500).json({ error: "Failed to fetch creator impact" });
    }
  });

  // === BUYBACK ENDPOINTS ===

  // Get buyback stats (public)
  app.get("/api/buyback/stats", async (req, res) => {
    try {
      const stats = await buybackService.getBuybackStats();
      res.json(stats);
    } catch (error) {
      console.error("Get buyback stats error:", error);
      res.status(500).json({ error: "Failed to fetch buyback stats" });
    }
  });

  // Get buyback history (public)
  app.get("/api/buyback/history", async (req, res) => {
    try {
      const buybacks = await storage.getAllBuybacks();
      res.json(buybacks.map(toPublicBuyback));
    } catch (error) {
      console.error("Get buyback history error:", error);
      res.status(500).json({ error: "Failed to fetch buyback history" });
    }
  });

  // Sync verified charity X handles (admin only)
  // This endpoint updates all charities with their verified X handles
  app.post("/api/admin/charities/sync-handles", async (req, res) => {
    const adminSecret = req.headers["x-admin-secret"] as string;
    if (!isAdminAuthorized(adminSecret)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      // Verified charity X handles - maintained list
      // (political advocacy organizations are not listed: shared/excluded-organizations.ts)
      const verifiedHandles: Record<string, string> = {
        // Major international charities
        'feeding-america': 'FeedingAmerica',
        'unicef': 'UNICEFUSA',
        'save-the-children': 'SavetheChildren',
        'doctors-without-borders': 'MSaborigenF_USA',
        'world-vision': 'WorldVisionUSA',
        'oxfam': 'Oxfam',
        'care': 'ABORIGEN_USA',
        'mercy-corps': 'mercycorps',
        'direct-relief': 'DirectRelief',
        'action-against-hunger': 'ActionAgainstHunger',
        'habitat-for-humanity': 'Habitat_org',
        'charity-water': 'charitywater',
        'water-org': 'water',
        'the-water-project': 'TheWaterProject',
        
        // Animal welfare
        'aspca': 'ASPCA',
        'humane-society': 'HusmaneSociety',
        'best-friends-animal-society': 'bestfriends',
        'world-wildlife-fund': 'World_Wildlife',
        
        // Health
        'st-jude': 'StJude',
        'american-cancer-society': 'AmericanCancer',
        'susan-g-komen': 'SusanGkomen',
        'alzheimers-association': 'alzassociation',
        'make-a-wish': 'MakeAWish',
        'american-heart': 'American_Heart',
        'march-of-dimes': 'MarchofDimes',
        'carter-center': 'CarterCenter',
        'trevor-project': 'trevorproject',
        'movember': 'Movember',
        
        // Veterans & military
        'wounded-warrior-project': 'WWP',
        'gary-sinise-foundation': 'GarySiniseFound',
        'team-rubicon': 'TeamRubicon',
        
        // Environment
        'rainforest-alliance': 'RnfrstAlliance',
        'nature-conservancy': 'nature_org',
        'one-tree-planted': 'onetreeplanted',
        'earthjustice': 'Earthjustice',
        'sierra-club-foundation': 'SierraClub',
        'environmental-defense-fund': 'EnvDefenseFund',
        'ocean-conservancy': 'OurOcean',
        'oceana': 'oceana',
        
        // Education
        'khan-academy': 'khanacademy',
        'room-to-read': 'roomtoread',
        'pencils-of-promise': 'PencilsOfPromis',
        'teach-for-all': 'TeachForAll',
        'girls-who-code': 'GirlsWhoCode',
        'wikimedia': 'wikimedia',
        
        // Humanitarian & disaster relief
        'american-red-cross': 'RedCross',
        'british-red-cross': 'RedCross',
        'red-cross-icrc': 'ICRC',
        'international-rescue-committee': 'theIRC',
        'world-central-kitchen': 'WCKitchen',
        'convoy-of-hope': 'ConvoyofHope',
        'samaritans-purse': 'SamaritansPurse',
        'islamic-relief': 'IslamicRelief',
        'catholic-relief': 'CatholicRelief',
        'salvation-army': 'SalvationArmyUS',
        
        // Food & hunger
        'no-kid-hungry': 'nokidhungry',
        'meals-on-wheels': 'MealsOnWheels',
        'rise-against-hunger': 'RiseAgstHunger',
        'food-yoga-international': 'fflglobal',
        'akshaya-patra': 'AkshayaPatra',
        'heifer-international': 'Heifer',
        'wfp': 'WFP',
        
        // Global development
        'globalgiving': 'GlobalGiving',
        'kiva': 'Kiva',
        'global-fund': 'GlobalFund',
        'givedirectly': 'GiveDirectly',
        'partners-in-health': 'PIH',
        'gates-foundation': 'gatesfoundation',
        'giveIndia': 'GiveIndia',
        'unhcr': 'Refugees',
        
        // Mental health
        'crisis-text-line': 'CrisisTextLine',
        'nami': 'NAMICommunicate',
        'mental-health-america': 'MentalHealthAm',
        'beyond-blue': 'beyondblue',
        
        // Community & civil rights
        'special-olympics': 'SpecialOlympics',
        'big-brothers-big-sisters': 'BigBrothersBig',
        'girl-scouts': 'GirlScouts',
        'goodwill': 'GoodwillIntl',
        'united-way': 'UnitedWay',
        'comic-relief': 'comicrelief',
        'innocence-project': 'innocence',
        
        // Other verified
        'charity-navigator': 'CharityNav',
        'pratham': 'prataborigenham',
      };

      let updated = 0;
      let notFound = 0;
      const invalid: string[] = [];

      for (const [charityId, entry] of Object.entries(verifiedHandles)) {
        if (isExcludedOrganization({ id: charityId, twitterHandle: entry })) continue;
        // Only real X usernames are saved; invalid entries in the list are skipped and reported
        const handle = normalizeXHandle(entry);
        if (!handle.ok) {
          invalid.push(`${charityId}: ${entry}`);
          continue;
        }
        const charity = await storage.getCharityById(charityId);
        if (charity) {
          await storage.updateCharityXHandle(charityId, handle.handle, true);
          updated++;
        } else {
          notFound++;
        }
      }

      res.json({
        success: true,
        message: `Synced ${updated} verified charity X handles`,
        updated,
        notFound,
        invalid,
      });
    } catch (error) {
      console.error("Sync handles error:", error);
      res.status(500).json({ error: "Failed to sync charity handles" });
    }
  });

  // Trigger manual buyback (admin only)
  app.post("/api/admin/buyback/execute", async (req, res) => {
    const adminSecret = req.headers["x-admin-secret"] as string;
    if (!isAdminAuthorized(adminSecret)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    try {
      const { amount } = req.body;
      const result = await buybackService.executeBuyback(amount);
      
      if (result.success) {
        res.json({
          success: true,
          message: `Buyback completed: ${result.solSpent?.toFixed(4)} SOL -> ${result.fyiReceived?.toFixed(2)} FYI`,
          txSignature: result.txSignature,
          solSpent: result.solSpent,
          fyiReceived: result.fyiReceived,
        });
      } else {
        res.status(400).json({
          success: false,
          error: result.error,
        });
      }
    } catch (error) {
      console.error("Execute buyback error:", error);
      res.status(500).json({ error: "Failed to execute buyback" });
    }
  });

  return httpServer;
}
