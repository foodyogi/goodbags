import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useWallet } from "@solana/wallet-adapter-react";
import { useConnection } from "@solana/wallet-adapter-react";
import { WalletConnectButton } from "@/components/wallet-connect-button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { VersionedTransaction } from "@solana/web3.js";
import { z } from "zod";

function base64ToUint8Array(base64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { Rocket, Mail, Wallet, CheckCircle2, Loader2, ExternalLink, Heart, AlertTriangle, Shield, Upload, Link as LinkIcon, Info, Coins, FlaskConical, LayoutDashboard, CheckCircle, XCircle } from "lucide-react";
import { SiX } from "react-icons/si";
import { Link } from "wouter";
import { SPLIT_COPY } from "@shared/launch-split-copy";
import { saveLaunchRequest, type LaunchRequestView } from "@/lib/launch-requests";
import { Input as PlainInput } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  DONATION_TIERS,
  type DonationTier,
  NEW_LAUNCH_MIN_CHARITY_PERCENT,
  NEW_LAUNCH_SPLITS,
  effectiveSplitForNewLaunch,
  formatPercent,
} from "@shared/feeSplit";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useState, useEffect, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { CharitySearch, SelectedCharityDisplay } from "@/components/charity-search";
import { CoinPreview } from "@/components/coin-preview";
import { useUpload } from "@/hooks/use-upload";
import { solscanUrl } from "@shared/solana";
import { logLaunchTxCheck } from "@/lib/launch-tx-check";

// Helper to parse and format error messages for user-friendly display
// Detects Solana RPC errors vs other errors and provides appropriate guidance
function formatLaunchError(error: Error): string {
  const message = error.message || String(error);
  
  // Check for JSON-RPC format (Solana RPC errors)
  // These come in format: {"jsonrpc":"2.0","error":{"code":403,"message":"Access forbidden"},"id":"..."}
  const jsonRpcMatch = message.match(/\{"jsonrpc".*?"error".*?"code":\s*(\d+).*?"message":"([^"]+)"/);
  if (jsonRpcMatch) {
    const code = parseInt(jsonRpcMatch[1], 10);
    const rpcMessage = jsonRpcMatch[2];
    
    if (code === 403 || rpcMessage.toLowerCase().includes('forbidden')) {
      return "Solana network connection was rejected (rate limited). The public RPC endpoint has usage limits. Please try again in a minute, or contact support if this persists.";
    }
    if (code === 429 || rpcMessage.toLowerCase().includes('rate')) {
      return "Too many requests to Solana network. Please wait a moment and try again.";
    }
    return `Solana network error: ${rpcMessage}. Please try again.`;
  }
  
  // Check for standalone 403 mention
  if (message.includes('403') && (message.includes('forbidden') || message.includes('Forbidden'))) {
    return "Network connection was rejected. This is usually temporary - please try again in a minute.";
  }
  
  // Check for timeout errors
  if (message.toLowerCase().includes('timeout') || message.includes('ETIMEDOUT')) {
    return "Request timed out. The Solana network may be congested. Please try again.";
  }
  
  // Check for user rejection
  if (message.toLowerCase().includes('user rejected') || message.toLowerCase().includes('cancelled')) {
    return "Transaction was cancelled. You can try again when ready.";
  }
  
  // Return original message if no special formatting needed
  return message;
}

// Helper to get URL params (works in Phantom browser)
function getUrlParams(): URLSearchParams {
  if (typeof window === 'undefined') return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

// LocalStorage key for persisting form data across wallet connection round-trips
const FORM_DATA_STORAGE_KEY = 'goodbags_token_form_data';

interface StoredFormData {
  name: string;
  symbol: string;
  description: string;
  imageUrl: string;
  initialBuyAmount: string;
  donateCreatorPercent?: number; // 0, 25, 50, 75, or 100
  charity?: {
    id: string;
    name: string;
    category: string;
    source: 'local' | 'change';
    solanaAddress?: string | null;
    onboarded?: boolean;
  };
  timestamp: number;
}

// Save form data to localStorage (called before wallet connection redirect)
function saveFormDataToStorage(data: Omit<StoredFormData, 'timestamp'>): void {
  if (typeof window === 'undefined') return;
  try {
    const stored: StoredFormData = {
      ...data,
      timestamp: Date.now(),
    };
    localStorage.setItem(FORM_DATA_STORAGE_KEY, JSON.stringify(stored));
    console.log('[TokenLaunchForm] Form data saved to localStorage');
  } catch (e) {
    console.error('[TokenLaunchForm] Failed to save form data:', e);
  }
}

// Load form data from localStorage (called on mount)
function loadFormDataFromStorage(): StoredFormData | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = localStorage.getItem(FORM_DATA_STORAGE_KEY);
    if (!stored) return null;
    const data = JSON.parse(stored) as StoredFormData;
    // Only use stored data if it's less than 30 minutes old
    const thirtyMinutes = 30 * 60 * 1000;
    if (Date.now() - data.timestamp > thirtyMinutes) {
      clearFormDataFromStorage();
      return null;
    }
    return data;
  } catch (e) {
    console.error('[TokenLaunchForm] Failed to load form data:', e);
    return null;
  }
}

// Clear form data from localStorage (called after successful launch or form reset)
function clearFormDataFromStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(FORM_DATA_STORAGE_KEY);
    console.log('[TokenLaunchForm] Form data cleared from localStorage');
  } catch (e) {
    console.error('[TokenLaunchForm] Failed to clear form data:', e);
  }
}

interface TokenNameSearchResult {
  local: { name: string; symbol: string; mintAddress: string }[];
  external: { name: string; symbol: string; mintAddress: string; launchpad?: string }[];
  hasExternalSearch: boolean;
}

interface SelectedCharity {
  id: string;
  name: string;
  mission?: string | null;
  category: string;
  website?: string | null;
  logoUrl?: string | null;
  solanaAddress?: string | null;
  twitterHandle?: string | null;
  countryName?: string | null;
  source: "local" | "change";
  // false: not onboarded yet, so the creator asks the charity's permission before launching
  onboarded?: boolean;
}

type ImageSourceType = "url" | "upload";

const tokenLaunchFormSchemaWithCharity = z.object({
  name: z.string().min(1, "Token name is required").max(32, "Token name must be 32 characters or less"),
  symbol: z.string().min(1, "Ticker is required").max(10, "Ticker must be 10 characters or less").toUpperCase(),
  description: z.string().max(500, "Description must be 500 characters or less").optional(),
  imageUrl: z.string().url("Must be a valid URL").optional().or(z.literal("")),
  initialBuyAmount: z.string().refine((val) => {
    const num = parseFloat(val);
    return !isNaN(num) && num >= 0;
  }, "Initial buy amount must be a valid number"),
});

type TokenLaunchFormData = z.infer<typeof tokenLaunchFormSchemaWithCharity>;

interface LaunchResult {
  success: boolean;
  isTest?: boolean;
  token?: {
    id?: string;
    name: string;
    symbol: string;
    mintAddress: string;
    transactionSignature: string | null;
  };
  charity?: {
    id: string;
    name: string;
    status?: string;
    hasWallet?: boolean;
  };
  // Test launches only: the split the coin would get on-chain
  feeSplit?: {
    donateCreatorPercent: number;
    charityPercent: number;
    creatorPercent: number;
    buybackPercent: number;
  };
  error?: string;
}

type LaunchStep = "idle" | "preparing" | "signing-config" | "signing-launch" | "recording" | "complete";

export function TokenLaunchForm() {
  const { connected, publicKey, signTransaction, signAllTransactions, connecting } = useWallet();
  const { connection } = useConnection();
  const { toast } = useToast();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [launchResult, setLaunchResult] = useState<LaunchResult | null>(null);
  const [launchStep, setLaunchStep] = useState<LaunchStep>("idle");
  const [selectedCharity, setSelectedCharity] = useState<SelectedCharity | null>(null);
  const [imageSource, setImageSource] = useState<ImageSourceType>("url");
  
  // Creator donation percent - can donate 0%, 25%, 50%, 75%, or 100% of their 20% share
  const [donateCreatorPercent, setDonateCreatorPercent] = useState<number>(0);

  // Test launch: a dry run on GoodBags' server (POST /api/tokens/test-launch). No wallet,
  // no transaction, no Bags.fm launch call, nothing on-chain and nothing saved.
  const [testMode, setTestMode] = useState(false);

  // Launch requests: permission from a charity that hasn't onboarded, asked BEFORE launch
  // (server/launch-requests.ts). launchRequest is set when launching from an approved request.
  const [launchRequest, setLaunchRequest] = useState<{ id: string; key: string; charityName: string } | null>(null);
  const [creatorEmail, setCreatorEmail] = useState("");
  const [requestResult, setRequestResult] = useState<{ message: string; charityEmailFound: boolean; emailSent: boolean } | null>(null);
  const needsPermission = !!selectedCharity && selectedCharity.onboarded === false && !launchRequest;
  
  // Token name duplicate detection
  const [nameSearchResults, setNameSearchResults] = useState<TokenNameSearchResult | null>(null);
  const [isSearchingName, setIsSearchingName] = useState(false);
  const nameSearchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  
  // Track if form was pre-filled from URL or localStorage (mobile flow)
  const [prefilledFromUrl, setPrefilledFromUrl] = useState(false);
  const urlParamsProcessedRef = useRef(false);
  const formRestoredRef = useRef(false);
  
  // Ref to launch button section for auto-scroll after wallet connection
  const launchButtonRef = useRef<HTMLDivElement>(null);
  
  // Track previous connection state for detecting wallet connection
  const wasConnectedRef = useRef(connected);
  
  // Wallet adapter is required for signing transactions (real launches)
  const hasWalletForSigning = connected && publicKey;
  
  // Image upload
  const { uploadFile, isUploading: isUploadingImage, progress: uploadProgress } = useUpload({
    onSuccess: (response) => {
      // Set the object path as the image URL - server will serve it
      const imageUrl = window.location.origin + response.objectPath;
      form.setValue("imageUrl", imageUrl);
      setImageSource("url");
      toast({
        title: "Image Uploaded",
        description: "Your token image has been uploaded successfully.",
      });
    },
    onError: (error) => {
      toast({
        title: "Upload Failed",
        description: error.message || "Failed to upload image. Please try again.",
        variant: "destructive",
      });
    },
  });

  const { data: bagsStatus } = useQuery<{ configured: boolean }>({
    queryKey: ["/api/bags/status"],
  });

  const form = useForm<TokenLaunchFormData>({
    resolver: zodResolver(tokenLaunchFormSchemaWithCharity),
    defaultValues: {
      name: "",
      symbol: "",
      description: "",
      imageUrl: "",
      initialBuyAmount: "0",
    },
  });

  // Populate form from URL params (mobile flow - coming from Phantom deep link)
  useEffect(() => {
    // Only run once
    if (urlParamsProcessedRef.current) return;
    
    const params = getUrlParams();
    const launchReady = params.get('launch_ready') === '1';
    
    if (!launchReady) return;
    
    urlParamsProcessedRef.current = true;
    console.log('[TokenLaunchForm] Detected launch_ready params, populating form...');
    
    // Populate form fields
    const name = params.get('name');
    const symbol = params.get('symbol');
    const desc = params.get('desc');
    const img = params.get('img');
    const buy = params.get('buy');
    const donate = params.get('donate');
    
    if (name) form.setValue('name', name);
    if (symbol) form.setValue('symbol', symbol);
    if (desc) form.setValue('description', desc);
    if (img) form.setValue('imageUrl', img);
    if (buy) form.setValue('initialBuyAmount', buy);
    
    // Populate donation percentage if passed
    if (donate) {
      const donatePercent = parseInt(donate, 10);
      if ([0, 25, 50, 75, 100].includes(donatePercent)) {
        setDonateCreatorPercent(donatePercent);
      }
    }
    
    // Populate charity if passed
    const charityId = params.get('charity');
    const charityName = params.get('charityName');
    const charitySource = params.get('charitySource') as 'local' | 'change' | null;
    
    if (charityId && charityName && charitySource) {
      setSelectedCharity({
        id: charityId,
        name: charityName,
        category: 'general',
        source: charitySource,
      });
    }
    
    setPrefilledFromUrl(true);
    
    // IMPORTANT: Save the URL-populated form data to localStorage immediately!
    // This ensures the data persists across OAuth redirects in Phantom's browser
    // (Phantom browser has different localStorage than the original mobile browser)
    const donatePercentValue = donate ? parseInt(donate, 10) : 0;
    const formDataToSave = {
      name: name || '',
      symbol: symbol || '',
      description: desc || '',
      imageUrl: img || '',
      initialBuyAmount: buy || '0',
      donateCreatorPercent: [0, 25, 50, 75, 100].includes(donatePercentValue) ? donatePercentValue : 0,
      charity: charityId && charityName && charitySource ? {
        id: charityId,
        name: charityName,
        category: 'general',
        source: charitySource,
      } : undefined,
    };
    saveFormDataToStorage(formDataToSave);
    console.log('[TokenLaunchForm] Saved URL params to localStorage for OAuth persistence');
    
    // Clean up URL params (optional - keeps URL clean)
    const cleanUrl = new URL(window.location.href);
    cleanUrl.search = '';
    window.history.replaceState({}, '', cleanUrl.toString());
    
    console.log('[TokenLaunchForm] Form populated from URL params');
  }, [form]);
  
  // Launch from an approved launch request (?request=<id>&key=<creator key>, from My Impact or the email)
  useEffect(() => {
    const params = getUrlParams();
    const requestId = params.get("request");
    const key = params.get("key");
    if (!requestId || !key) return;
    urlParamsProcessedRef.current = true;
    (async () => {
      const res = await fetch(`/api/launch-requests/${encodeURIComponent(requestId)}?key=${encodeURIComponent(key)}`);
      const request: LaunchRequestView | null = res.ok ? await res.json() : null;
      if (!request) {
        toast({ title: "Request not found", description: "This launch link isn't valid.", variant: "destructive" });
        return;
      }
      saveLaunchRequest({ id: request.id, key, charityName: request.charityName, symbol: request.coin.symbol });
      if (request.status !== "approved" || !request.charityRecordId) {
        toast({ title: "Not ready to launch", description: `This request is ${request.status}.`, variant: "destructive" });
        return;
      }
      // The coin launches with the details the charity approved (the server enforces this)
      form.setValue("name", request.coin.name);
      form.setValue("symbol", request.coin.symbol);
      form.setValue("description", request.coin.description ?? "");
      form.setValue("imageUrl", request.coin.imageUrl ?? "");
      form.setValue("initialBuyAmount", request.coin.initialBuyAmount);
      setDonateCreatorPercent(request.coin.donateCreatorPercent);
      setSelectedCharity({ id: request.charityRecordId, name: request.charityName, category: "general", source: "local", onboarded: true });
      setLaunchRequest({ id: request.id, key, charityName: request.charityName });
    })().catch(() => toast({ title: "Couldn't load the request", variant: "destructive" }));
  }, [form, toast]);

  // Fallback: Restore form data from localStorage if URL params weren't available
  useEffect(() => {
    // Only run once, and only if URL params weren't processed
    if (formRestoredRef.current || urlParamsProcessedRef.current) return;
    formRestoredRef.current = true;
    
    const storedData = loadFormDataFromStorage();
    if (!storedData) return;
    
    console.log('[TokenLaunchForm] Restoring form data from localStorage...');
    
    // Restore form fields
    if (storedData.name) form.setValue('name', storedData.name);
    if (storedData.symbol) form.setValue('symbol', storedData.symbol);
    if (storedData.description) form.setValue('description', storedData.description);
    if (storedData.imageUrl) form.setValue('imageUrl', storedData.imageUrl);
    if (storedData.initialBuyAmount) form.setValue('initialBuyAmount', storedData.initialBuyAmount);
    
    // Restore donation percentage
    if (storedData.donateCreatorPercent !== undefined && [0, 25, 50, 75, 100].includes(storedData.donateCreatorPercent)) {
      setDonateCreatorPercent(storedData.donateCreatorPercent);
    }
    
    // Restore charity selection
    if (storedData.charity) {
      setSelectedCharity({
        id: storedData.charity.id,
        name: storedData.charity.name,
        category: storedData.charity.category,
        source: storedData.charity.source,
        solanaAddress: storedData.charity.solanaAddress,
        onboarded: storedData.charity.onboarded,
      });
    }
    
    // Check if any data was actually restored
    const hasData = storedData.name || storedData.symbol || storedData.charity || storedData.donateCreatorPercent;
    if (hasData) {
      setPrefilledFromUrl(true);
      console.log('[TokenLaunchForm] Form restored from localStorage');
    }
  }, [form]);
  
  // Auto-scroll to launch button when wallet connects (after returning from Phantom)
  useEffect(() => {
    const justConnected = connected && !wasConnectedRef.current;
    wasConnectedRef.current = connected;
    
    if (justConnected && prefilledFromUrl && launchButtonRef.current) {
      // Small delay to let the UI update
      setTimeout(() => {
        launchButtonRef.current?.scrollIntoView({ 
          behavior: 'smooth', 
          block: 'center' 
        });
        console.log('[TokenLaunchForm] Auto-scrolled to launch button after wallet connection');
      }, 300);
    }
  }, [connected, prefilledFromUrl]);

  // Watch the name field for debounced duplicate detection
  const watchedName = form.watch("name");
  // Live coin preview under the image field (pasted link or upload)
  const watchedImageUrl = form.watch("imageUrl");
  const watchedSymbol = form.watch("symbol");
  
  useEffect(() => {
    // Clear previous timeout
    if (nameSearchTimeoutRef.current) {
      clearTimeout(nameSearchTimeoutRef.current);
    }
    
    // Clear results if name is too short
    if (!watchedName || watchedName.trim().length < 2) {
      setNameSearchResults(null);
      setIsSearchingName(false);
      return;
    }
    
    setIsSearchingName(true);
    
    // Debounce the search by 500ms
    nameSearchTimeoutRef.current = setTimeout(async () => {
      try {
        const response = await fetch(`/api/tokens/search/name?q=${encodeURIComponent(watchedName.trim())}`);
        if (response.ok) {
          const data = await response.json();
          setNameSearchResults(data);
        }
      } catch (error) {
        console.error("Token name search error:", error);
      } finally {
        setIsSearchingName(false);
      }
    }, 500);
    
    return () => {
      if (nameSearchTimeoutRef.current) {
        clearTimeout(nameSearchTimeoutRef.current);
      }
    };
  }, [watchedName]);

  const launchMutation = useMutation({
    mutationFn: async (data: TokenLaunchFormData) => {
      if (!selectedCharity) throw new Error("Please select a charity");

      if (testMode) {
        // Same steps as a real launch, but nothing is signed or sent to Solana
        setLaunchStep("preparing");
        await new Promise((resolve) => setTimeout(resolve, 500));
        setLaunchStep("signing-config");
        await new Promise((resolve) => setTimeout(resolve, 500));
        setLaunchStep("signing-launch");
        await new Promise((resolve) => setTimeout(resolve, 500));
        setLaunchStep("recording");

        const response = await fetch("/api/tokens/test-launch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...data,
            charityId: selectedCharity.id,
            charitySource: selectedCharity.source,
            charitySolanaAddress: selectedCharity.solanaAddress,
            donateCreatorPercent,
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) {
          throw new Error(result.error || "Test launch failed");
        }
        return result as LaunchResult;
      }
      
      // Real Mode: Requires wallet connection
      if (!publicKey) throw new Error("Wallet not connected");
      
      const creatorWallet = publicKey.toBase58();
      // Launching from an approved request: the server uses the request's charity, recipient and coin
      const requestRef = launchRequest ? { launchRequestId: launchRequest.id, creatorKey: launchRequest.key } : {};
      
      // Step 1: Prepare token metadata
      setLaunchStep("preparing");
      const prepareResponse = await apiRequest("POST", "/api/tokens/prepare", {
        ...data,
        charityId: selectedCharity.id,
        charitySource: selectedCharity.source,
        charitySolanaAddress: selectedCharity.solanaAddress,
        creatorWallet,
        ...requestRef,
      });
      const prepareResult = await prepareResponse.json();
      
      if (!prepareResult.success) {
        throw new Error(prepareResult.error || "Failed to prepare token");
      }

      const { tokenMint, metadataUrl, mock } = prepareResult;
      let transactionSignature = "";

      // If SDK is configured (not mock mode), handle signing
      if (!mock) {
        // Wallet must support signing for real transactions
        if (!signTransaction) {
          throw new Error("Wallet does not support signing. Please use a compatible wallet.");
        }

        // Step 2: Create and sign fee share config transactions
        // Send charityId for server-side validation (security: server looks up charity wallet)
        setLaunchStep("signing-config");
        const configResponse = await apiRequest("POST", "/api/tokens/config", {
          tokenMint,
          creatorWallet,
          charityId: selectedCharity.id,
          charitySource: selectedCharity.source,
          charitySolanaAddress: selectedCharity.solanaAddress,
          donateCreatorPercent,
          ...requestRef,
        });
        const configResult = await configResponse.json();
        
        if (!configResult.success) {
          throw new Error(configResult.error || "Failed to create config");
        }

        // Sign and send config transactions if any
        if (configResult.transactions && configResult.transactions.length > 0) {
          for (const [index, txBase64] of configResult.transactions.entries()) {
            const txBytes = base64ToUint8Array(txBase64);
            const tx = VersionedTransaction.deserialize(txBytes);
            await logLaunchTxCheck(`Fee config transaction ${index + 1} of ${configResult.transactions.length}`, tx, txBase64);
            const signedTx = await signTransaction(tx);
            const sig = await connection.sendRawTransaction(signedTx.serialize());
            const confirmation = await connection.confirmTransaction(sig, "confirmed");
            if (confirmation.value.err) {
              throw new Error(`Config transaction failed: ${JSON.stringify(confirmation.value.err)}`);
            }
          }
        }

        // Step 3: Create and sign launch transaction
        setLaunchStep("signing-launch");
        const launchTxResponse = await apiRequest("POST", "/api/tokens/launch-tx", {
          tokenMint,
          metadataUrl,
          configKey: configResult.configKey,
          creatorWallet,
          initialBuyAmountSol: data.initialBuyAmount,
          ...requestRef,
        });
        const launchTxResult = await launchTxResponse.json();
        
        if (!launchTxResult.success) {
          throw new Error(launchTxResult.error || "Failed to create launch transaction");
        }

        if (launchTxResult.transaction) {
          const txBytes = base64ToUint8Array(launchTxResult.transaction);
          const tx = VersionedTransaction.deserialize(txBytes);
          await logLaunchTxCheck("Launch transaction", tx, launchTxResult.transaction);
          const signedTx = await signTransaction(tx);
          transactionSignature = await connection.sendRawTransaction(signedTx.serialize());
          const confirmation = await connection.confirmTransaction(transactionSignature, "confirmed");
          if (confirmation.value.err) {
            throw new Error(`Launch transaction failed: ${JSON.stringify(confirmation.value.err)}`);
          }
        }
      }

      // Step 4: Record the launch in our database
      setLaunchStep("recording");
      const recordResponse = await apiRequest("POST", "/api/tokens/launch", {
        ...data,
        charityId: selectedCharity.id,
        charitySource: selectedCharity.source,
        charitySolanaAddress: selectedCharity.solanaAddress,
        creatorWallet,
        mintAddress: tokenMint,
        transactionSignature: transactionSignature || `mock_tx_${Date.now()}`,
        donateCreatorPercent,
        ...requestRef,
      });
      
      return await recordResponse.json() as LaunchResult;
    },
    onSuccess: (data) => {
      setLaunchStep("complete");
      if (data.success && data.token && data.isTest) {
        // Keep the form filled in so the creator can go on to a real launch
        setLaunchResult(data);
        toast({
          title: "Test launch complete",
          description: "Nothing was created on-chain and nothing was saved.",
        });
        return;
      }
      if (data.success && data.token) {
        setLaunchResult(data);
        // Clear stored form data after successful launch
        clearFormDataFromStorage();
        setLaunchRequest(null);
        setPrefilledFromUrl(false);
        queryClient.invalidateQueries({ queryKey: ["/api/tokens"] });
        queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
        toast({
          title: "Token Launched Successfully!",
          description: `${data.token.name} (${data.token.symbol}) is now live on Solana`,
        });
        form.reset();
      }
    },
    onError: (error: Error) => {
      setLaunchStep("idle");
      const friendlyMessage = formatLaunchError(error);
      toast({
        title: "Launch Failed",
        description: friendlyMessage,
        variant: "destructive",
      });
    },
  });

  // Ask a charity that hasn't onboarded for permission. Nothing is signed or sent on-chain.
  const requestMutation = useMutation({
    mutationFn: async (data: TokenLaunchFormData) => {
      if (!selectedCharity) throw new Error("Please select a charity");
      if (!publicKey) throw new Error("Connect the wallet you'll launch the coin with");
      const response = await apiRequest("POST", "/api/launch-requests", {
        creatorWallet: publicKey.toBase58(),
        creatorEmail: creatorEmail.trim(),
        charitySource: selectedCharity.source,
        charityId: selectedCharity.id,
        name: data.name,
        symbol: data.symbol,
        description: data.description || null,
        imageUrl: data.imageUrl || null,
        initialBuyAmount: data.initialBuyAmount,
        donateCreatorPercent,
      });
      return response.json() as Promise<{ success: boolean; requestId: string; creatorKey: string; message: string; charityEmailFound: boolean; emailSent: boolean }>;
    },
    onSuccess: (result, data) => {
      saveLaunchRequest({ id: result.requestId, key: result.creatorKey, charityName: selectedCharity?.name ?? "", symbol: data.symbol.toUpperCase() });
      setRequestResult({ message: result.message, charityEmailFound: result.charityEmailFound, emailSent: result.emailSent });
      clearFormDataFromStorage();
      toast({ title: "Permission request saved", description: result.message });
    },
    onError: (error: Error) => {
      toast({ title: "Request not sent", description: error.message, variant: "destructive" });
    },
  });

  const getStepMessage = () => {
    if (testMode) {
      switch (launchStep) {
        case "preparing":
          return "TEST: checking token details...";
        case "signing-config":
          return "TEST: checking the charity and fee split...";
        case "signing-launch":
          return "TEST: simulating the launch (nothing to sign)...";
        case "recording":
          return "TEST: preparing the result...";
        default:
          return "Running test launch...";
      }
    }
    // Real mode messages
    switch (launchStep) {
      case "preparing":
        return "Creating token metadata...";
      case "signing-config":
        return "Please sign the fee configuration transaction...";
      case "signing-launch":
        return "Please sign the launch transaction...";
      case "recording":
        return "Recording launch to database...";
      default:
        return "Launching...";
    }
  };

  const truncateAddress = (address: string) => {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  };

  const handleCharitySelect = (charity: { 
    id: string; 
    name: string; 
    mission?: string | null; 
    category: string; 
    website?: string | null; 
    logoUrl?: string | null; 
    solanaAddress?: string | null;
    twitterHandle?: string | null;
    countryName?: string | null;
    source: "local" | "change";
    onboarded?: boolean;
  }) => {
    setRequestResult(null);
    const rawId = charity.id.replace(/^(local-|change-)/, "");
    const source = charity.source;
    setSelectedCharity({
      ...charity,
      id: rawId,
      source,
    });
  };

  if (launchResult?.success && launchResult.token && launchResult.isTest) {
    const split = launchResult.feeSplit;
    return (
      <Card className="w-full max-w-lg mx-auto border-purple-500/50" data-testid="card-test-launch-result">
        <CardHeader className="text-center pb-4">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-purple-500/15">
            <FlaskConical className="h-8 w-8 text-purple-500" />
          </div>
          <Badge variant="outline" className="mx-auto mb-2 border-purple-500/50 text-purple-600 dark:text-purple-400" data-testid="badge-test-launch">
            TEST
          </Badge>
          <CardTitle className="text-2xl">TEST launch complete</CardTitle>
          <CardDescription>
            This was a test. No wallet was asked to sign, no transaction was sent, no SOL was spent,
            nothing was created on-chain and nothing was saved.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg bg-muted/50 p-4 space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Name</span>
              <span className="font-medium">{launchResult.token.name}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Ticker</span>
              <span className="font-mono font-medium">{launchResult.token.symbol}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Mint address</span>
              <span className="font-mono text-sm" data-testid="text-test-mint">{launchResult.token.mintAddress} (TEST, not real)</span>
            </div>
          </div>

          {launchResult.charity && (
            <div className="rounded-lg border border-pink-500/20 bg-pink-500/5 p-4">
              <div className="flex items-center gap-2 mb-2">
                <Heart className="h-4 w-4 text-pink-500" />
                <span className="text-sm font-medium">Supported Charity (TEST)</span>
              </div>
              <span className="text-sm">{launchResult.charity.name}</span>
            </div>
          )}

          {split && (
            <div className="rounded-lg border p-4 space-y-2 text-sm" data-testid="section-test-fee-split">
              <p className="font-medium">Fee split this coin would get on-chain (TEST)</p>
              <div className="flex justify-between"><span className="text-muted-foreground">Charity</span><span>{formatPercent(split.charityPercent)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">You (creator, including the 25% deployer share)</span><span>{formatPercent(split.creatorPercent)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">FYI buyback</span><span>{formatPercent(split.buybackPercent)}</span></div>
              <p className="text-xs text-muted-foreground">You chose to donate {split.donateCreatorPercent}% of your creator share.</p>
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            onClick={() => setLaunchResult(null)}
            className="w-full"
            data-testid="button-back-from-test"
          >
            Back to the launch form
          </Button>
          <p className="text-xs text-center text-muted-foreground">
            Your details are kept. Turn off test launch to launch for real.
          </p>
        </CardContent>
      </Card>
    );
  }

  if (launchResult?.success && launchResult.token) {
    return (
      <Card className="w-full max-w-lg mx-auto border-secondary/50">
        <CardHeader className="text-center pb-4">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-secondary/20">
            <CheckCircle2 className="h-8 w-8 text-secondary" />
          </div>
          <CardTitle className="text-2xl">
            Token Launched!
          </CardTitle>
          <CardDescription>
            Your token is now live on Solana
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg bg-muted/50 p-4 space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Name</span>
              <span className="font-medium">{launchResult.token.name}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Ticker</span>
              <span className="font-mono font-medium">{launchResult.token.symbol}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Mint Address</span>
              <span className="font-mono text-sm">{truncateAddress(launchResult.token.mintAddress)}</span>
            </div>
          </div>

          {launchResult.charity && (
            <div className="rounded-lg border border-pink-500/20 bg-pink-500/5 p-4">
              <div className="flex items-center gap-2 mb-2">
                <Heart className="h-4 w-4 text-pink-500" />
                <span className="text-sm font-medium">Supported Charity</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm">{launchResult.charity.name}</span>
                <Badge variant="default">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Verified
                </Badge>
              </div>
            </div>
          )}
          
          <div className="flex flex-col gap-2">
            <Link href="/dashboard">
              <Button className="w-full gap-2" data-testid="button-view-dashboard">
                <LayoutDashboard className="h-4 w-4" />
                View Dashboard
              </Button>
            </Link>
            {!launchResult.isTest && (
              <>
                <a
                  href={`https://bags.fm/${launchResult.token.mintAddress}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full"
                >
                  <Button variant="secondary" className="w-full gap-2" data-testid="button-view-bags">
                    <ExternalLink className="h-4 w-4" />
                    View on Bags.fm
                  </Button>
                </a>
                <a
                  href={solscanUrl("token", launchResult.token.mintAddress)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full"
                >
                  <Button variant="outline" className="w-full gap-2" data-testid="button-view-solscan">
                    <ExternalLink className="h-4 w-4" />
                    View on Solscan
                  </Button>
                </a>
              </>
            )}
            <Button 
              type="button"
              variant="outline"
              onClick={() => {
                clearFormDataFromStorage();
                setSelectedCharity(null);
                setLaunchResult(null);
              }} 
              className="w-full"
              data-testid="button-launch-another"
            >
              Launch Another Token
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Login is now optional - users just need wallet connection like Bags.fm

  return (
    <Card className="w-full max-w-lg mx-auto">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Rocket className="h-5 w-5 text-primary" />
          Launch New Token
        </CardTitle>
        <CardDescription>
          Launch a charity coin. At least {NEW_LAUNCH_MIN_CHARITY_PERCENT}% of its shared trading fees go to the charity you pick.
        </CardDescription>
        {bagsStatus?.configured === false && (
          <div className="mt-2 rounded-md bg-yellow-500/10 border border-yellow-500/30 p-2 text-xs text-yellow-600 dark:text-yellow-400">
            Development mode: Tokens will be simulated (Bags SDK not configured)
          </div>
        )}
      </CardHeader>
      <CardContent>
        {/* Ready to Launch Status - shows when form is pre-filled from mobile deep link */}
        {prefilledFromUrl && hasWalletForSigning && !testMode && (
          <div className="mb-4 rounded-lg border border-primary/50 bg-primary/10 p-4" data-testid="ready-to-launch-status">
            <div className="flex items-center gap-3 mb-2">
              <div className="h-3 w-3 rounded-full bg-primary animate-pulse" />
              <p className="text-sm font-bold text-primary">
                Ready to Launch!
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              Your token details have been saved. Review below and click "Launch Token" to mint on Solana.
            </p>
          </div>
        )}

        {/* Waiting for wallet connection - shows when form pre-filled but wallet not yet connected */}
        {prefilledFromUrl && !hasWalletForSigning && connecting && !testMode && (
          <div className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4" data-testid="connecting-wallet-status">
            <div className="flex items-center gap-3 mb-2">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              <p className="text-sm font-bold text-amber-700 dark:text-amber-400">
                Connecting Wallet...
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              Please approve the connection request in your wallet.
            </p>
          </div>
        )}

        {/* Form pre-filled but wallet not connected (and not currently connecting) */}
        {prefilledFromUrl && !isAuthenticated && !testMode && (
          <div className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4" data-testid="login-needed-status">
            <div className="flex items-center gap-3 mb-2">
              <SiX className="h-4 w-4 text-amber-600" />
              <p className="text-sm font-bold text-amber-700 dark:text-amber-400">
                Login to Launch
              </p>
            </div>
            <p className="text-xs text-muted-foreground mb-3">
              Your token details are saved below. Login with X to continue with the launch.
            </p>
            <Button
              onClick={() => {
                const currentPath = window.location.pathname + window.location.search + (window.location.hash || '#launch-form');
                window.location.href = `/api/login?returnTo=${encodeURIComponent(currentPath)}`;
              }}
              className="h-9 text-sm gap-2"
              data-testid="button-login-form"
            >
              <SiX className="h-3.5 w-3.5" />
              Login with X
            </Button>
          </div>
        )}
        
        {prefilledFromUrl && isAuthenticated && !hasWalletForSigning && !connecting && !testMode && (
          <div className="mb-4 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4" data-testid="wallet-needed-status">
            <div className="flex items-center gap-3 mb-2">
              <Wallet className="h-4 w-4 text-amber-600" />
              <p className="text-sm font-bold text-amber-700 dark:text-amber-400">
                Connect Wallet to Launch
              </p>
            </div>
            <p className="text-xs text-muted-foreground mb-3">
              Your token details are saved below. Connect your wallet to complete the launch.
            </p>
            <WalletConnectButton 
              className="h-9 text-sm"
              redirectPath="/launch"
              data-testid="button-wallet-connect-form"
            />
          </div>
        )}
        
        {/* Wallet Status Indicator */}
        {hasWalletForSigning && !prefilledFromUrl && !testMode && (
          <div className="mb-4 rounded-lg border border-green-500/30 bg-green-500/10 p-3 flex items-center gap-3" data-testid="wallet-connected-status">
            <div className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
            <div className="flex-1">
              <p className="text-sm font-medium text-green-700 dark:text-green-400">
                Wallet Connected
              </p>
              <p className="text-xs text-muted-foreground">
                {publicKey?.toString().slice(0, 4)}...{publicKey?.toString().slice(-4)}
              </p>
            </div>
            <WalletConnectButton 
              className="bg-transparent p-0 h-auto text-xs text-muted-foreground hover:text-foreground"
              redirectPath="/launch"
              data-testid="button-wallet-manage-form"
            />
          </div>
        )}
        
        <Form {...form}>
          <form onSubmit={form.handleSubmit((data) => (needsPermission && !testMode ? requestMutation.mutate(data) : launchMutation.mutate(data)))} className="space-y-5">
            {launchRequest && (
              <div className="rounded-lg border border-green-500/30 bg-green-500/10 p-3 text-sm" data-testid="banner-launch-request">
                <CheckCircle2 className="h-4 w-4 text-green-600 inline mr-1" />
                Approved by <strong>{launchRequest.charityName}</strong>, ready to launch. The coin launches with the details the
                charity approved, and its share goes to the payout the charity confirmed.
              </div>
            )}
            <FormField
              control={form.control}
              name="name"
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel className="flex items-center justify-between">
                    <span>Token Name</span>
                    {field.value.length > 0 && (
                      field.value.length >= 1 && field.value.length <= 32 ? (
                        <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                          <CheckCircle className="h-3 w-3" />
                          Valid
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 text-xs text-destructive">
                          <XCircle className="h-3 w-3" />
                          Too long
                        </span>
                      )
                    )}
                  </FormLabel>
                  <div className="relative">
                    <FormControl>
                      <Input 
                        placeholder="e.g. Doge Moon" 
                        {...field} 
                        className={field.value.length > 0 ? (field.value.length <= 32 ? "border-green-500/50 focus-visible:ring-green-500/30" : "border-destructive") : ""}
                        data-testid="input-token-name"
                      />
                    </FormControl>
                    {isSearchingName && (
                      <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
                    )}
                  </div>
                  <FormDescription className="flex items-center justify-between">
                    <span>Required, 1-32 characters</span>
                    <span className={field.value.length > 32 ? "text-destructive font-medium" : ""}>{field.value.length}/32</span>
                  </FormDescription>
                  
                  {/* Duplicate name warning */}
                  {nameSearchResults && (nameSearchResults.local.length > 0 || nameSearchResults.external.length > 0) && (
                    <div className="mt-2 rounded-md bg-amber-500/10 border border-amber-500/20 p-3 text-sm" data-testid="warning-token-name-exists">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 flex-shrink-0" />
                        <div className="space-y-2">
                          <p className="font-medium text-amber-700 dark:text-amber-400">
                            Similar tokens found on Bags.fm
                          </p>
                          <div className="space-y-1 text-xs text-muted-foreground">
                            {nameSearchResults.local.slice(0, 3).map((token) => (
                              <div key={token.mintAddress} className="flex items-center gap-2">
                                <Badge variant="secondary" className="text-xs">GoodBags</Badge>
                                <span>{token.name} ({token.symbol})</span>
                              </div>
                            ))}
                            {nameSearchResults.external.slice(0, 3).map((token) => (
                              <div key={token.mintAddress} className="flex items-center gap-2">
                                <Badge variant="outline" className="text-xs">Bags.fm</Badge>
                                <span>{token.name} ({token.symbol})</span>
                              </div>
                            ))}
                          </div>
                          <p className="text-xs text-amber-600 dark:text-amber-500">
                            You can still launch, but consider a unique name to avoid confusion.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                  
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="symbol"
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel className="flex items-center justify-between">
                    <span>Ticker</span>
                    {field.value.length > 0 && (
                      field.value.length >= 1 && field.value.length <= 10 ? (
                        <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                          <CheckCircle className="h-3 w-3" />
                          Valid
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 text-xs text-destructive">
                          <XCircle className="h-3 w-3" />
                          Too long
                        </span>
                      )
                    )}
                  </FormLabel>
                  <FormControl>
                    <Input 
                      placeholder="e.g. DMOON" 
                      className={`uppercase font-mono ${field.value.length > 0 ? (field.value.length <= 10 ? "border-green-500/50 focus-visible:ring-green-500/30" : "border-destructive") : ""}`}
                      {...field}
                      onChange={(e) => field.onChange(e.target.value.toUpperCase())}
                      data-testid="input-token-symbol"
                    />
                  </FormControl>
                  <FormDescription className="flex items-center justify-between">
                    <span>Required, 1-10 characters, uppercase</span>
                    <span className={field.value.length > 10 ? "text-destructive font-medium" : ""}>{field.value.length}/10</span>
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="description"
              render={({ field, fieldState }) => (
                <FormItem>
                  <FormLabel className="flex items-center justify-between">
                    <span>Description (optional)</span>
                    {(field.value || "").length > 500 && (
                      <span className="flex items-center gap-1 text-xs text-destructive">
                        <XCircle className="h-3 w-3" />
                        Too long
                      </span>
                    )}
                  </FormLabel>
                  <FormControl>
                    <Textarea 
                      placeholder="Tell the world about your token..."
                      className={`resize-none ${(field.value || "").length > 500 ? "border-destructive" : ""}`}
                      rows={3}
                      {...field}
                      data-testid="input-token-description"
                    />
                  </FormControl>
                  <FormDescription className="flex items-center justify-between">
                    <span>Brief description of your token</span>
                    <span className={(field.value || "").length > 500 ? "text-destructive font-medium" : ""}>{(field.value || "").length}/500</span>
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Image Source Selection */}
            <div className="space-y-3">
              <FormLabel>Token Image (optional)</FormLabel>
              <RadioGroup
                value={imageSource}
                onValueChange={(value) => setImageSource(value as ImageSourceType)}
                className="grid grid-cols-2 gap-2"
              >
                <div>
                  <RadioGroupItem value="url" id="image-url" className="peer sr-only" />
                  <Label
                    htmlFor="image-url"
                    className="flex flex-col items-center justify-center rounded-md border-2 border-muted bg-popover p-3 hover-elevate cursor-pointer peer-data-[state=checked]:border-primary [&:has([data-state=checked])]:border-primary"
                    data-testid="radio-image-url"
                  >
                    <LinkIcon className="h-5 w-5 mb-1" />
                    <span className="text-xs font-medium">URL</span>
                  </Label>
                </div>
                <div>
                  <RadioGroupItem value="upload" id="image-upload" className="peer sr-only" />
                  <Label
                    htmlFor="image-upload"
                    className="flex flex-col items-center justify-center rounded-md border-2 border-muted bg-popover p-3 hover-elevate cursor-pointer peer-data-[state=checked]:border-primary [&:has([data-state=checked])]:border-primary"
                    data-testid="radio-image-upload"
                  >
                    <Upload className="h-5 w-5 mb-1" />
                    <span className="text-xs font-medium">Upload</span>
                  </Label>
                </div>
              </RadioGroup>
              
              {imageSource === "url" && (
                <FormField
                  control={form.control}
                  name="imageUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormControl>
                        <Input 
                          placeholder="https://..." 
                          {...field}
                          data-testid="input-token-image"
                        />
                      </FormControl>
                      <FormDescription>
                        Direct link to your token&apos;s logo image
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
              
              {imageSource === "upload" && (
                <div className="rounded-lg border-2 border-dashed border-muted p-6 text-center">
                  {isUploadingImage ? (
                    <div className="space-y-3">
                      <Loader2 className="h-8 w-8 mx-auto animate-spin text-primary" />
                      <p className="text-sm text-muted-foreground">
                        Uploading... {uploadProgress}%
                      </p>
                    </div>
                  ) : (
                    <>
                      <Upload className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
                      <p className="text-sm text-muted-foreground mb-2">
                        Click to select an image file
                      </p>
                      <Input
                        type="file"
                        accept="image/png,image/jpeg,image/gif,image/webp"
                        className="max-w-[200px] mx-auto"
                        data-testid="input-image-upload"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            if (file.size > 10 * 1024 * 1024) {
                              toast({
                                title: "File Too Large",
                                description: "Please select an image under 10MB.",
                                variant: "destructive",
                              });
                              return;
                            }
                            await uploadFile(file);
                          }
                        }}
                      />
                      <p className="text-xs text-muted-foreground mt-2">
                        PNG, JPG, GIF, or WebP up to 10MB
                      </p>
                    </>
                  )}
                </div>
              )}

              <CoinPreview
                imageUrl={watchedImageUrl}
                name={watchedName}
                symbol={watchedSymbol}
                onRemove={() => form.setValue("imageUrl", "", { shouldValidate: true })}
              />
            </div>

            <FormField
              control={form.control}
              name="initialBuyAmount"
              render={({ field, fieldState }) => {
                const numValue = parseFloat(field.value || "0");
                const isValid = !isNaN(numValue) && numValue >= 0;
                const hasValue = field.value && field.value !== "0" && field.value !== "";
                return (
                <FormItem>
                  <FormLabel className="flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <Coins className="h-4 w-4 text-primary" />
                      Initial Buy Amount (SOL)
                    </span>
                    {hasValue && (
                      isValid ? (
                        numValue >= 0.1 ? (
                          <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                            <CheckCircle className="h-3 w-3" />
                            Good amount
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-3 w-3" />
                            Low liquidity
                          </span>
                        )
                      ) : (
                        <span className="flex items-center gap-1 text-xs text-destructive">
                          <XCircle className="h-3 w-3" />
                          Invalid
                        </span>
                      )
                    )}
                  </FormLabel>
                  <FormControl>
                    <div className="relative">
                      <Input 
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="0.1" 
                        {...field}
                        className={hasValue && isValid && numValue >= 0.1 ? "border-green-500/50 focus-visible:ring-green-500/30" : ""}
                        data-testid="input-initial-buy"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                        SOL
                      </span>
                    </div>
                  </FormControl>
                  <FormDescription>
                    Amount of SOL to buy at launch (optional, 0.1+ recommended)
                  </FormDescription>
                  <FormMessage />
                  
                  {/* SOL Funding Best Practice Guidance */}
                  <div className="mt-3 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3 space-y-2" data-testid="section-sol-guidance">
                    <div className="flex items-start gap-2">
                      <Info className="h-4 w-4 text-blue-500 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-xs font-medium text-blue-700 dark:text-blue-400">Best Practice Guidance</p>
                      </div>
                    </div>
                    <ul className="text-xs text-muted-foreground space-y-1 pl-6 list-disc">
                      <li><strong>Minimum recommended:</strong> 0.1 SOL to create initial liquidity</li>
                      <li><strong>Moderate launch:</strong> 0.5 - 1 SOL for better price stability</li>
                      <li><strong>Strong launch:</strong> 2+ SOL for significant initial market cap</li>
                      <li><strong>Transaction fee:</strong> ~0.01 SOL is needed for network fees</li>
                    </ul>
                    <p className="text-xs text-muted-foreground pt-1 border-t border-blue-500/10">
                      Higher initial buy = larger starting market cap and more trading liquidity
                    </p>
                  </div>
                </FormItem>
                );
              }}
            />

            <div className="space-y-2">
              <FormLabel className="flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <Heart className="h-4 w-4 text-pink-500" />
                  Choose Your Cause
                </span>
                {selectedCharity && (
                  <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                    <CheckCircle className="h-3 w-3" />
                    Selected
                  </span>
                )}
              </FormLabel>
              {selectedCharity ? (
                <SelectedCharityDisplay 
                  charity={selectedCharity} 
                  onClear={() => setSelectedCharity(null)} 
                />
              ) : (
                <CharitySearch 
                  onSelect={handleCharitySelect}
                  selectedId={null}
                />
              )}
              {!selectedCharity && (
                <p className="text-xs text-destructive">Please select a charity to continue</p>
              )}
            </div>

            <div className="rounded-lg border border-muted bg-muted/30 p-4 space-y-3">
              {(() => {
                const validTier = DONATION_TIERS.includes(donateCreatorPercent as DonationTier)
                  ? (donateCreatorPercent as DonationTier)
                  : 0;
                const split = effectiveSplitForNewLaunch(validTier);
                return (
                  <>
                    <p className="text-xs text-muted-foreground">{SPLIT_COPY.intro}</p>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">{SPLIT_COPY.charity}</span>
                      <span className="font-medium" data-testid="text-split-charity">{formatPercent(split.charityPercent)}</span>
                    </div>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">{SPLIT_COPY.creator}</span>
                      <span className="font-medium" data-testid="text-split-creator">{formatPercent(split.creatorPercent)}</span>
                    </div>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">{SPLIT_COPY.buyback}</span>
                      <span className="font-medium" data-testid="text-split-buyback">{formatPercent(split.buybackPercent)}</span>
                    </div>
                  </>
                );
              })()}
              <div className="pt-2 border-t border-muted space-y-2">
                <p className="text-xs text-muted-foreground">{SPLIT_COPY.deployerNote}</p>
                <p className="text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">How the charity gets paid:</span>{" "}
                  the charity's share builds up in the coin's fee config and the charity claims it on{" "}
                  <a href="https://bags.fm" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Bags.fm</a>{" "}
                  with its X account or Solana wallet. Every claim is public on Solscan.
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-yellow-500/30 bg-yellow-500/5 p-4 space-y-3" data-testid="disclosure-accountability">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-yellow-600 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-medium text-yellow-700 dark:text-yellow-500">Creator Accountability</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    By launching this token, you understand:
                  </p>
                </div>
              </div>
              <ul className="text-xs text-muted-foreground space-y-2 pl-6 list-disc">
                <li>
                  <strong>Charity Notification:</strong> The selected charity will be notified about your token and can review it.
                </li>
                <li>
                  <strong>Approval Required:</strong> A charity that hasn&apos;t onboarded must approve your coin before it can be launched; it&apos;s then labeled &quot;Official&quot;. Onboarded charities can approve or deny a coin after launch: approved coins are labeled &quot;Official&quot; while denied ones show &quot;Not Endorsed&quot;.
                </li>
                <li>
                  <strong>Wallet Tracking:</strong> Your creator wallet address is permanently recorded on-chain and linked to this token.
                </li>
                <li>
                  <strong>Reputation:</strong> Creating tokens without charity approval may damage your reputation and future tokens.
                </li>
              </ul>
              <div className="flex items-center gap-2 pt-2 border-t border-yellow-500/20">
                <Shield className="h-3.5 w-3.5 text-green-600" />
                <p className="text-xs text-green-600 dark:text-green-500">
                  GoodBags protects charities from misrepresentation
                </p>
              </div>
            </div>

            {/* Donate Creator Share Selector */}
            <div className="rounded-lg border border-pink-500/30 bg-pink-500/5 p-4" data-testid="section-donate-creator-share">
              <div className="flex items-center gap-2 mb-3">
                <Heart className="h-4 w-4 text-pink-500" />
                <div>
                  <p className="text-sm font-medium">Donate My Creator Share</p>
                  <p className="text-xs text-muted-foreground">
                    Give some or all of your creator share to charity. Each option shows the split this coin gets on-chain.
                  </p>
                </div>
              </div>
              <div className="grid gap-2" role="radiogroup" aria-label="Creator donation">
                {NEW_LAUNCH_SPLITS.map((split) => {
                  const selected = donateCreatorPercent === split.tier;
                  return (
                    <Button
                      key={split.tier}
                      type="button"
                      size="sm"
                      role="radio"
                      aria-checked={selected}
                      variant={selected ? "default" : "outline"}
                      className={`h-auto justify-between gap-3 py-2 text-left ${selected ? "bg-pink-500 hover:bg-pink-600 border-pink-500" : ""}`}
                      onClick={() => setDonateCreatorPercent(split.tier)}
                      data-testid={`btn-donate-${split.tier}`}
                    >
                      <span className="font-semibold">Donate {split.tier}%</span>
                      <span className="text-xs font-normal">
                        Charity {formatPercent(split.charityPercent)} · You {formatPercent(split.creatorPercent)} · Buyback {formatPercent(split.buybackPercent)}
                      </span>
                    </Button>
                  );
                })}
              </div>
              {donateCreatorPercent === 100 && (
                <p className="text-xs text-pink-600 dark:text-pink-400 mt-3">
                  Maximum impact: {formatPercent(NEW_LAUNCH_SPLITS[NEW_LAUNCH_SPLITS.length - 1].charityPercent)} of this coin's shared fees go to the charity.
                  You keep only the 25% deployer share that Bags.fm pays to every deployer.
                </p>
              )}
            </div>

            {/* Test launch toggle */}
            <div className="rounded-lg border border-purple-500/30 bg-purple-500/5 p-4" data-testid="section-test-mode">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="switch-test-mode" className="flex items-center gap-2 cursor-pointer">
                  <FlaskConical className="h-4 w-4 text-purple-500 shrink-0" />
                  <span className="text-sm font-medium">Test launch (no wallet, no transaction, nothing on-chain)</span>
                </Label>
                <Switch
                  id="switch-test-mode"
                  checked={testMode}
                  onCheckedChange={setTestMode}
                  data-testid="switch-test-mode"
                />
              </div>
              {testMode && (
                <p className="mt-3 pt-3 border-t border-purple-500/20 text-xs text-purple-600 dark:text-purple-400">
                  Runs the launch flow as a dry run: GoodBags checks your details, charity and donation choice and shows
                  the fee split your coin would get. You don't need to log in or connect a wallet, nothing is signed,
                  no SOL is spent, and nothing is saved or shown anywhere on the site.
                </p>
              )}
            </div>

            {needsPermission && !testMode && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 space-y-3" data-testid="section-permission-request">
                <p className="text-sm">
                  <strong>{selectedCharity?.name}</strong> hasn't onboarded on GoodBags yet, so it has to approve this coin first.
                  We'll email the charity your coin details and fee split. Nothing is launched and no SOL is spent until it approves;
                  then you launch from <Link href="/my-impact" className="text-primary hover:underline">My Impact</Link> with one click.
                </p>
                <div className="space-y-1">
                  <Label htmlFor="input-creator-email" className="text-xs">Your email (optional, to hear when the charity decides)</Label>
                  <PlainInput
                    id="input-creator-email"
                    type="email"
                    placeholder="you@example.com"
                    value={creatorEmail}
                    onChange={(e) => setCreatorEmail(e.target.value)}
                    data-testid="input-creator-email"
                  />
                </div>
                {requestResult && (
                  <div className="rounded-md border p-3 text-sm space-y-1" data-testid="text-request-result">
                    <p>{requestResult.message}</p>
                    {!requestResult.charityEmailFound && (
                      <p>
                        <Link href="/charities/apply" className="text-primary hover:underline">Invite it to register</Link>
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            <div ref={launchButtonRef}>
              {!isAuthenticated && !testMode ? (
                <div className="rounded-lg border border-border bg-muted/50 p-4 text-center">
                  <SiX className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground mb-3">
                    Login with X to launch your token
                  </p>
                  <Button
                    onClick={() => {
                      saveFormDataToStorage({
                        name: form.getValues('name') || '',
                        symbol: form.getValues('symbol') || '',
                        description: form.getValues('description') || '',
                        imageUrl: form.getValues('imageUrl') || '',
                        initialBuyAmount: form.getValues('initialBuyAmount') || '0',
                        donateCreatorPercent,
                        charity: selectedCharity ? {
                          id: selectedCharity.id,
                          name: selectedCharity.name,
                          category: selectedCharity.category,
                          source: selectedCharity.source,
                          solanaAddress: selectedCharity.solanaAddress,
                          onboarded: selectedCharity.onboarded,
                        } : undefined,
                      });
                      const currentPath = window.location.pathname + window.location.search + (window.location.hash || '#launch-form');
                      window.location.href = `/api/login?returnTo=${encodeURIComponent(currentPath)}`;
                    }}
                    className="gap-2"
                    disabled={authLoading}
                    data-testid="button-login-launch"
                  >
                    {authLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <SiX className="h-3.5 w-3.5" />
                    )}
                    Login with X
                  </Button>
                </div>
              ) : !hasWalletForSigning && !testMode ? (
                <div className="rounded-lg border border-border bg-muted/50 p-4 text-center">
                  <Wallet className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground mb-3">
                    Connect your wallet to launch your token
                  </p>
                  <WalletConnectButton 
                    redirectPath="/"
                    formData={{
                      name: form.getValues('name'),
                      symbol: form.getValues('symbol'),
                      description: form.getValues('description'),
                      imageUrl: form.getValues('imageUrl'),
                      initialBuyAmount: form.getValues('initialBuyAmount'),
                      charityId: selectedCharity?.id,
                      charityName: selectedCharity?.name,
                      charitySource: selectedCharity?.source,
                      donateCreatorPercent,
                    }}
                    onBeforeRedirect={() => {
                      saveFormDataToStorage({
                        name: form.getValues('name') || '',
                        symbol: form.getValues('symbol') || '',
                        description: form.getValues('description') || '',
                        imageUrl: form.getValues('imageUrl') || '',
                        initialBuyAmount: form.getValues('initialBuyAmount') || '0',
                        donateCreatorPercent,
                        charity: selectedCharity ? {
                          id: selectedCharity.id,
                          name: selectedCharity.name,
                          category: selectedCharity.category,
                          source: selectedCharity.source,
                          solanaAddress: selectedCharity.solanaAddress,
                          onboarded: selectedCharity.onboarded,
                        } : undefined,
                      });
                    }}
                    data-testid="button-connect-wallet-launch"
                  />
                </div>
              ) : (
                <Button 
                  type="submit" 
                  className="w-full gap-2"
                  disabled={launchMutation.isPending || requestMutation.isPending || !selectedCharity}
                  data-testid="button-submit-launch"
                >
                  {requestMutation.isPending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Sending request...
                    </>
                  ) : needsPermission && !testMode ? (
                    <>
                      <Mail className="h-4 w-4" />
                      Request permission from this charity
                    </>
                  ) : launchMutation.isPending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {getStepMessage()}
                    </>
                  ) : testMode ? (
                    <>
                      <FlaskConical className="h-4 w-4" />
                      Run Test Launch
                    </>
                  ) : (
                    <>
                      <Rocket className="h-4 w-4" />
                      Launch Token
                    </>
                  )}
                </Button>
              )}
            </div>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
