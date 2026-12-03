import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { debugLog, debugWarn, debugError } from '../../utils/debugLog.js';
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../app/context/AuthContext";
import { useCartWishlist } from "../../app/context/CartWishlistContext";
import { cartService } from "../../services/cart.service.js";
import { addressService } from "../../services/address.service.js";
import { validatePincode } from "../../services/pincode.service.js";
import { deliveryService, cartChargesService } from "../../services/delivery.service.js";
import { couponsService } from "../../services/coupons.service.js";
import { orderService } from "../../services/order.service.js";
import { paymentService } from "../../services/payment.service.js";
import { walletService } from "../../services/wallet.service.js";
import { ROUTES, getProductPath } from "../../utils/constants";
import { PAYMENT_MODES } from "../../utils/paymentMode";
import { trackEvent, trackPixelAddPaymentInfo } from "../../analytics";
import {
  loadRazorpayScript,
  getRazorpayAmountInPaise,
  requiresRazorpayCheckout,
  isCreateOrderResponseSettled,
  isOrderPaymentSettled,
  isOrderPaymentFailed,
  pollUntilOrderSettled,
} from "./paymentCheckout.js";
import { getServerOrderValue, navigateToOrderFailed, navigateToThankYou } from "./orderConversion.js";
import { orderAttributionField } from "../../analytics/attribution.js";
import { getAddressPhoneInputError, shouldConfirmIndianPhoneStartsWith91, ADDRESS_PHONE_91_CONFIRM_MESSAGE, sanitizeAddressPhoneInput, getLoginPhoneForAddress } from "../../utils/validators.js";
// Pay later (Nimbbl) — disabled for now
// import {
//   formatNimblePayLaterUnavailableMessage,
//   getNimbleReturnUrl,
//   buildNimbblVerifyBody,
//   hasNimbblVerifyPayload,
//   shouldPollNimbblOrderStatus,
//   isNimbblPaymentCancelled,
//   isBelowNimblePayLaterMinimum,
//   NIMBLE_MIN_ORDER_AMOUNT,
//   preloadNimbleCheckout,
//   openNimbleCheckout,
// } from './paymentCheckout.js'
import {
  DEFAULT_DONATION_AMOUNT,
  DONATION_MAX_AMOUNT,
  donationStateFromCart,
  buildDonationApiParams,
  buildDonationOrderBody,
  getActiveDonationAmount,
  getDonationFromApiPayload,
  isDonationUiInSync,
  resolveDonationLineAmount,
  applyDonationToFinalPayable,
} from "../../utils/donation.js";
import { adjustSummaryForPaymentModeCharges, getApplicableCodCharge } from "../../utils/cartCharges.js";
import DonationPicker from "../../shared/components/DonationPicker.jsx";
import {
  BindOfferBillRows,
  BindOfferProgressBanner,
  BillSummaryItemTotal,
} from "../../shared/components/BindOfferCartExtras.jsx";
import CartItemDescription from "../../shared/components/CartItemDescription.jsx";
import FreeGiftPicker from "../../shared/components/FreeGiftPicker.jsx";

/** Delivery is India-only; API still expects countryCode. */
const INDIA_PHONE_CODE = "+91";

const POLL_INTERVAL_MS = 2500;
const POLL_MAX_ATTEMPTS = 40;
// const NIMBLE_POLL_MAX_ATTEMPTS = 8

function formatRs(num) {
  if (num == null || Number.isNaN(num)) return "Rs 0";
  return `Rs ${Number(num).toLocaleString("en-IN", { maximumFractionDigits: 0, minimumFractionDigits: 0 })}`;
}

function formatRsDiscount(num) {
  const formatted = formatRs(num);
  return formatted.startsWith("−") ? formatted : `−${formatted}`;
}

function formatAddress(addr) {
  if (!addr) return null;
  const parts = [addr.addressLine, addr.city, addr.state, addr.pinCode].filter(
    Boolean,
  );
  return parts.join(", ");
}

/** Cart line is unavailable — flags from cart API or insufficient qty. */
function isCartRowOutOfStock(row) {
  if (!row || typeof row !== "object") return false;
  if (row.outOfStock === true || row.inStock === false) return true;
  if (row.isAvailable === false || row.available === false) return true;
  if (row.variant?.inStock === false || row.variant?.outOfStock === true) return true;
  const available = Number(
    row.availableQuantity ??
      row.variant?.availableQuantity ??
      row.stock ??
      row.variant?.stock,
  );
  if (Number.isFinite(available) && available <= 0) return true;
  const qty = Number(row.quantity);
  if (Number.isFinite(available) && Number.isFinite(qty) && qty > available) {
    return true;
  }
  return false;
}

function cartRowStockKey(row) {
  return String(
    row?.variant?.sku ?? row?.sku ?? row?._id ?? row?.itemId?._id ?? row?.itemId ?? "",
  );
}

function cartRowDisplayName(row) {
  const name = row?.itemId?.name ?? row?.name ?? "Product";
  const size = row?.variant?.size ?? row?.variant?.sizeLabel ?? "";
  const color = row?.variant?.color ?? "";
  const bits = [name];
  if (color) bits.push(color);
  if (size) bits.push(`Size ${size}`);
  return bits.join(" · ");
}

/**
 * Pull SKU / item ids / names from place-order (or payment create) errors
 * so we can highlight the exact cart lines.
 */
function extractStockIssueFromError(err, cartItems = []) {
  const body = err?.response?.data ?? {};
  const data = body?.data ?? body;
  const message = String(body?.message ?? err?.message ?? "");
  const isStockError =
    /out\s*of\s*stock|insufficient\s*stock|not\s*enough\s*stock|stock\s*unavailable|unavailable.*stock|item(?:s)?\s*(?:are|is)\s*unavailable/i.test(
      message,
    ) ||
    Boolean(data?.outOfStock) ||
    Boolean(data?.isOutOfStock);

  const keys = new Set();
  const pushKey = (value) => {
    if (value == null || value === "") return;
    keys.add(String(value).trim());
  };

  const buckets = [
    data?.outOfStockItems,
    data?.outOfStockSkus,
    data?.unavailableItems,
    data?.unavailableSkus,
    data?.stockIssues,
    data?.failedItems,
    Array.isArray(data?.items) && isStockError ? data.items : null,
  ];

  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const entry of bucket) {
      if (typeof entry === "string" || typeof entry === "number") {
        pushKey(entry);
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      pushKey(entry.sku);
      pushKey(entry.variantSku);
      pushKey(entry._id);
      pushKey(entry.itemId?._id ?? entry.itemId);
      pushKey(entry.productId);
      pushKey(entry.name);
      pushKey(entry.productName);
      pushKey(entry.itemName);
    }
  }

  // Match SKU / product name mentioned in the free-text message.
  for (const row of cartItems) {
    const sku = row?.variant?.sku ?? row?.sku;
    const name = row?.itemId?.name;
    const msgLower = message.toLowerCase();
    if (sku && msgLower.includes(String(sku).toLowerCase())) {
      pushKey(cartRowStockKey(row));
    }
    if (name && msgLower.includes(String(name).toLowerCase())) {
      pushKey(cartRowStockKey(row));
    }
  }

  // If API only says "out of stock" with no ids, leave keys empty —
  // UI still uses row.outOfStock / availableQuantity from a cart refresh.
  return { isStockError, keys: [...keys], message };
}

function rowMatchesStockKeys(row, keys) {
  if (!keys?.length) return false;
  const candidates = [
    cartRowStockKey(row),
    row?.variant?.sku,
    row?.sku,
    row?._id,
    row?.itemId?._id,
    row?.itemId,
    row?.itemId?.name,
  ]
    .filter((v) => v != null && v !== "")
    .map((v) => String(v).toLowerCase());
  return keys.some((k) => candidates.includes(String(k).toLowerCase()));
}

/** Strip duplicate +91 / leading 0 so stored numbers match the 10-digit national format. */
function normalizeIndianPhoneDigits(
  phoneNumber,
  countryCode = INDIA_PHONE_CODE,
) {
  let digits = String(phoneNumber || "").replace(/\D/g, "");
  const codeDigits = String(countryCode || INDIA_PHONE_CODE).replace(/\D/g, "");
  if (codeDigits === "91" && digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  return digits;
}

function formatIndianPhoneForDisplay(
  phoneNumber,
  countryCode = INDIA_PHONE_CODE,
) {
  const digits = normalizeIndianPhoneDigits(phoneNumber, countryCode);
  if (digits.length !== 10) return null;
  return `${countryCode || INDIA_PHONE_CODE} ${digits}`;
}

function getIndianPhoneCorrectionNote(
  phoneNumber,
  countryCode = INDIA_PHONE_CODE,
) {
  const raw = String(phoneNumber || "").replace(/\D/g, "");
  const codeDigits = String(countryCode || INDIA_PHONE_CODE).replace(/\D/g, "");
  if (codeDigits === "91" && raw.length === 12 && raw.startsWith("91")) {
    return "Your saved number included the country code twice. Please confirm the corrected number below.";
  }
  return null;
}

function validateDeliveryAddress(addr) {
  if (!addr?._id) {
    return {
      valid: false,
      error:
        "Please add and select a delivery address before placing your order.",
    };
  }
  const phoneDigits = normalizeIndianPhoneDigits(
    addr.phoneNumber,
    addr.countryCode,
  );
  const phoneErr = getAddressPhoneInputError(phoneDigits);
  if (phoneErr) {
    return {
      valid: false,
      error:
        "Please check the number on your delivery address. Enter a valid 10-digit mobile without +91.",
    };
  }
  return {
    valid: true,
    phoneDigits,
    displayPhone: formatIndianPhoneForDisplay(
      addr.phoneNumber,
      addr.countryCode || INDIA_PHONE_CODE,
    ),
    phoneCorrectionNote: getIndianPhoneCorrectionNote(
      addr.phoneNumber,
      addr.countryCode,
    ),
  };
}

function formatCouponDate(dateVal) {
  if (!dateVal) return null;
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function isCouponApplicable(coupon, cartSubTotal) {
  if (cartSubTotal == null || Number.isNaN(cartSubTotal)) return false;
  const now = new Date();
  const minCart = coupon.minCartValue ?? 0;
  const maxCart = coupon.maxCartValue;
  if (minCart > 0 && cartSubTotal < minCart) return false;
  if (maxCart != null && maxCart > 0 && cartSubTotal > maxCart) return false;
  if (coupon.expiryDate) {
    const expiry = new Date(coupon.expiryDate);
    if (!Number.isNaN(expiry.getTime()) && expiry < now) return false;
  }
  if (coupon.startDate) {
    const start = new Date(coupon.startDate);
    if (!Number.isNaN(start.getTime()) && start > now) return false;
  }
  return true;
}

function isCouponAppliedInSummary(summaryData, expectedCode) {
  if (!summaryData) return false;
  const summary =
    summaryData?.cartSummary?.summary ??
    summaryData?.summary ??
    summaryData ??
    {};
  const summaryCouponCode = String(summary?.coupon?.code ?? "")
    .trim()
    .toUpperCase();
  const normalizedExpectedCode = String(expectedCode ?? "")
    .trim()
    .toUpperCase();
  const summaryDiscount = Number(summary?.coupon?.discountAmount ?? 0);

  if (normalizedExpectedCode) {
    return Boolean(
      summaryCouponCode &&
        summaryCouponCode === normalizedExpectedCode &&
        (summaryDiscount > 0 || summary?.coupon != null),
    );
  }
  return Boolean(summaryCouponCode && summaryDiscount > 0);
}

function CheckoutPage() {
  const location = useLocation();
  const { isAuthenticated, user } = useAuth();
  const { refetchCart, removeFromCart } = useCartWishlist();
  const cartState = location.state ?? {};
  const couponCodeFromCart = cartState.couponCode ?? null;
  const selectedAddressFromCart = cartState.selectedAddress ?? null;
  const addressesFromCart = Array.isArray(cartState.addresses)
    ? cartState.addresses
    : [];
  const donationFromCartNav = cartState.donation ?? null;

  const [cartData, setCartData] = useState(null);
  const [priceSummary, setPriceSummary] = useState(null);
  const [addresses, setAddresses] = useState(addressesFromCart);
  const [selectedAddress, setSelectedAddress] = useState(
    selectedAddressFromCart,
  );
  const [deliveryOptionsFromPincode, setDeliveryOptionsFromPincode] = useState(
    [],
  );
  const [couponInput, setCouponInput] = useState(couponCodeFromCart || "");
  const [appliedCouponCode, setAppliedCouponCode] =
    useState(couponCodeFromCart);
  const [couponModalOpen, setCouponModalOpen] = useState(false);
  const [availableCoupons, setAvailableCoupons] = useState([]);
  const [selectedGift, setSelectedGift] = useState(null);
  const [appliedCouponMeta, setAppliedCouponMeta] = useState(null);
  const [loadingCoupons, setLoadingCoupons] = useState(false);
  const [autoCouponReconciling, setAutoCouponReconciling] = useState(false);
  const [autoIncludedCouponCode, setAutoIncludedCouponCode] = useState(null);
  const [autoCouponDismissed, setAutoCouponDismissed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  /** SKUs / ids flagged out-of-stock by place-order API (when cart flags are stale). */
  const [stockIssueKeys, setStockIssueKeys] = useState([]);
  const [removingStockSku, setRemovingStockSku] = useState(null);
  const [couponError, setCouponError] = useState(null);
  const [addressFormOpen, setAddressFormOpen] = useState(false);
  const [addressFormLoading, setAddressFormLoading] = useState(false);
  const [addressFormError, setAddressFormError] = useState(null);
  const [addressFormPhoneError, setAddressFormPhoneError] = useState(null);
  const [addressFormPincodeError, setAddressFormPincodeError] = useState(null);
  const [addressFormPinLoading, setAddressFormPinLoading] = useState(false);
  const lastAddressFormPinRef = useRef(null);
  const [editingAddressId, setEditingAddressId] = useState(null);
  const [addressForm, setAddressForm] = useState({
    name: "",
    phoneNumber: "",
    addressLine: "",
    city: "",
    state: "",
    pinCode: "",
    addressType: "HOME",
    isDefault: true,
  });
  const [paymentMode, setPaymentMode] = useState("RAZORPAY");
  const initialDonation = donationStateFromCart(donationFromCartNav);
  const [donationEnabled, setDonationEnabled] = useState(
    initialDonation.donationEnabled,
  );
  const [donationAmount, setDonationAmount] = useState(
    initialDonation.donationAmount,
  );
  const [donationPresetUsed, setDonationPresetUsed] = useState(
    initialDonation.donationPresetUsed,
  );
  const [donationCustomMode, setDonationCustomMode] = useState(
    initialDonation.donationCustomMode,
  );
  const [donationError, setDonationError] = useState(null);
  const [useWalletForOnline, setUseWalletForOnline] = useState(false);
  const [walletBalance, setWalletBalance] = useState(0);
  const [walletBalanceLoading, setWalletBalanceLoading] = useState(false);
  const [activeCartCharges, setActiveCartCharges] = useState([]);
  const [codWarningOpen, setCodWarningOpen] = useState(false);
  const [addressConfirmOpen, setAddressConfirmOpen] = useState(false);
  const [placeOrderLoading, setPlaceOrderLoading] = useState(false);
  const [checkingPaymentStatus, setCheckingPaymentStatus] = useState(false);
  const [statusMessage, setStatusMessage] = useState(null);
  const [lastVerifyError, setLastVerifyError] = useState(null);
  const [lastVerifyPayload, setLastVerifyPayload] = useState(null);

  const paymentSuccessHandledRef = useRef(false);
  const initiateCheckoutTrackedRef = useRef(false);
  const prevCheckoutAddressIdRef = useRef(null);
  const prevPaymentModeRef = useRef(null);
  // const nimbleCheckoutActiveRef = useRef(false)
  // const nimbleVerifyingRef = useRef(false)
  const donationInitializedRef = useRef(Boolean(donationFromCartNav));
  const donationPendingIntentRef = useRef(null);

  const pollingIntervalRef = useRef(null);
  const priceSummaryRequestRef = useRef(0);
  const autoCouponReconcileAttemptedRef = useRef(false);

  const navigate = useNavigate();
  const addressId = selectedAddress?._id;
  const pincode = selectedAddress?.pinCode ?? null;
  const walletApplicable = paymentMode === PAYMENT_MODES.RAZORPAY;
  const deliveryAddressCheck = useMemo(
    () => validateDeliveryAddress(selectedAddress),
    [selectedAddress],
  );

  const refetchAddresses = useCallback(async () => {
    const req = { page: 1, limit: 50 };
    debugLog("[Checkout] REQ addressService.getAll:", req);
    const res = await addressService.getAll(req);
    debugLog("[Checkout] RES addressService.getAll:", res?.data);
    const list = res?.data?.data ?? res?.data;
    const arr = Array.isArray(list)
      ? list
      : (list?.addresses ?? list?.data ?? []);
    const addressList = Array.isArray(arr) ? arr : [];
    setAddresses(addressList);
    return addressList;
  }, []);

  const fetchCart = useCallback(
    async (addrId = null) => {
      const params = { limit: 100 };
      const id = addrId ?? addressId;
      if (id) params.addressId = id;
      if (pincode) params.pincode = String(pincode);
      debugLog("[Checkout] REQ cartService.my:", params);
      const res = await cartService.my(params);
      debugLog("[Checkout] RES cartService.my:", res?.data);
      const data = res?.data?.data ?? res?.data;
      setCartData(data);
      return data;
    },
    [addressId, pincode],
  );

  const fetchPriceSummary = useCallback(
    async (
      couponCode = null,
      paymentModeParam = paymentMode,
      useWalletParam = useWalletForOnline,
    ) => {
      const requestId = ++priceSummaryRequestRef.current;
      try {
        const params = {};
        if (couponCode) params.couponCode = couponCode;
        if (paymentModeParam) params.paymentMode = paymentModeParam;
        params.useWallet = useWalletParam ? "true" : "false";
        if (useWalletParam) {
          params.walletAmountToUse = Math.max(0, Number(walletBalance || 0));
        }
        const donationParams = buildDonationApiParams({
          donationEnabled,
          donationAmount,
          donationPresetUsed,
        });
        if (!donationParams) {
          setDonationError(
            `Enter a valid donation amount (0–${DONATION_MAX_AMOUNT}).`,
          );
          return null;
        }
        setDonationError(null);
        Object.assign(params, donationParams);
        debugLog("[Checkout] REQ cartService.getPriceSummary:", params);
        const res = await cartService.getPriceSummary(params);
        debugLog("[Checkout] RES cartService.getPriceSummary:", res?.data);
        const data = res?.data?.data ?? res?.data;
        if (requestId !== priceSummaryRequestRef.current) {
          debugLog(
            "[Checkout] IGNORE stale getPriceSummary success response",
            { requestId, latest: priceSummaryRequestRef.current },
          );
          return data;
        }
        setPriceSummary(data?.cartSummary ?? data);
        setCouponError(null);
        return data;
      } catch (err) {
        debugLog(
          "[Checkout] ERR cartService.getPriceSummary:",
          err?.response?.data ?? err?.message,
        );
        if (requestId !== priceSummaryRequestRef.current) {
          debugLog(
            "[Checkout] IGNORE stale getPriceSummary error response",
            { requestId, latest: priceSummaryRequestRef.current },
          );
          return null;
        }
        const msg =
          err?.response?.data?.message ??
          err?.message ??
          "Invalid coupon or coupon expired";
        setCouponError(msg);
        if (couponCode) {
          setAppliedCouponCode(null);
          setAppliedCouponMeta(null);
          const fallbackParams = {
            paymentMode: paymentModeParam,
            useWallet: useWalletParam ? "true" : "false",
            ...(useWalletParam
              ? { walletAmountToUse: Math.max(0, Number(walletBalance || 0)) }
              : {}),
            ...(buildDonationApiParams({
              donationEnabled,
              donationAmount,
              donationPresetUsed,
            }) || {}),
          };
          try {
            const fallbackRes = await cartService.getPriceSummary(fallbackParams);
            if (requestId === priceSummaryRequestRef.current) {
              const fallbackData =
                fallbackRes?.data?.data ?? fallbackRes?.data;
              setPriceSummary(fallbackData?.cartSummary ?? fallbackData);
            }
          } catch {
            setPriceSummary(null);
          }
        } else {
          setPriceSummary(null);
        }
        return null;
      }
    },
    [
      paymentMode,
      useWalletForOnline,
      walletBalance,
      donationEnabled,
      donationAmount,
      donationPresetUsed,
    ],
  );

  useEffect(() => {
    const apiDonation = getDonationFromApiPayload(
      priceSummary,
      cartData,
      donationFromCartNav ? { donation: donationFromCartNav } : null,
    );
    if (apiDonation == null) {
      if (!donationInitializedRef.current && cartData) {
        donationInitializedRef.current = true;
      }
      return;
    }

    const apiEnabled = Boolean(apiDonation.enabled && Number(apiDonation.amount) > 0);
    const pending = donationPendingIntentRef.current;
    if (pending) {
      if (Boolean(pending.enabled) !== apiEnabled) return;
      if (
        pending.enabled &&
        pending.amount != null &&
        Number(apiDonation.amount) !== Number(pending.amount)
      ) {
        return;
      }
      donationPendingIntentRef.current = null;
    }

    const next = donationStateFromCart(apiDonation);
    const ui = { donationEnabled, donationAmount, donationPresetUsed };
    if (isDonationUiInSync(ui, apiDonation)) {
      donationInitializedRef.current = true;
      return;
    }

    setDonationEnabled(next.donationEnabled);
    setDonationAmount(next.donationAmount);
    setDonationPresetUsed(next.donationPresetUsed);
    setDonationCustomMode(next.donationCustomMode);
    donationInitializedRef.current = true;
  }, [
    priceSummary,
    cartData,
    donationFromCartNav,
    donationEnabled,
    donationAmount,
    donationPresetUsed,
  ]);

  const handleDonationPresetSelect = (amount) => {
    const current = getActiveDonationAmount({
      donationEnabled,
      donationAmount,
      donationPresetUsed,
    });
    if (donationEnabled && current === amount) {
      donationPendingIntentRef.current = { enabled: false, amount: 0 };
      setDonationEnabled(false);
      setDonationPresetUsed(false);
      setDonationAmount("");
      setDonationCustomMode(false);
    } else {
      donationPendingIntentRef.current = { enabled: true, amount };
      setDonationEnabled(true);
      setDonationAmount(String(amount));
      setDonationPresetUsed(amount === DEFAULT_DONATION_AMOUNT);
      setDonationCustomMode(false);
    }
    setDonationError(null);
  };

  const fetchAvailableCoupons = useCallback(async () => {
    const req = { page: 1, limit: 50 };
    debugLog("[Checkout] REQ couponsService.getAvailable:", req);
    const res = await couponsService.getAvailable(req);
    debugLog("[Checkout] RES couponsService.getAvailable:", res?.data);
    const data = res?.data?.data ?? res?.data;
    const list = Array.isArray(data) ? data : (data?.data ?? []);
    return Array.isArray(list) ? list : [];
  }, []);

  const fetchWalletBalance = useCallback(async () => {
    if (!isAuthenticated) {
      setWalletBalance(0);
      return;
    }
    setWalletBalanceLoading(true);
    try {
      const res = await walletService.getCashBalance();
      const data = res?.data?.data ?? {};
      setWalletBalance(Number(data?.balance || 0));
    } catch {
      setWalletBalance(0);
    } finally {
      setWalletBalanceLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    debugLog("[Checkout] init effect", { isAuthenticated });
    if (!isAuthenticated) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const fromCart = selectedAddressFromCart != null;
    let defaultAddr = null;
    let addressList = [];
    debugLog("[Checkout] REQ addressService.getDefaultAddress");
    addressService
      .getDefaultAddress()
      .then((res) => {
        debugLog(
          "[Checkout] RES addressService.getDefaultAddress:",
          res?.data,
        );
        const data = res?.data?.data ?? res?.data;
        defaultAddr = data;
        if (!fromCart && data) setSelectedAddress(data);
        return data;
      })
      .catch(() => null)
      .then(() => {
        const req = { page: 1, limit: 50 };
        debugLog("[Checkout] REQ addressService.getAll (init):", req);
        return addressService.getAll(req).then((res) => {
          debugLog(
            "[Checkout] RES addressService.getAll (init):",
            res?.data,
          );
          const list = res?.data?.data ?? res?.data;
          const arr = Array.isArray(list)
            ? list
            : (list?.addresses ?? list?.data ?? []);
          addressList = Array.isArray(arr) ? arr : [];
          setAddresses(addressList);
          if (fromCart && selectedAddressFromCart?._id != null) {
            const found = addressList.find(
              (a) =>
                String(a._id ?? "") === String(selectedAddressFromCart._id),
            );
            if (found) setSelectedAddress(found);
            else setSelectedAddress(selectedAddressFromCart);
          } else if (!fromCart && !defaultAddr && addressList.length)
            setSelectedAddress(addressList[0]);
          return addressList;
        });
      })
      .catch(() => [])
      .then((list) => {
        const fromCartId =
          fromCart && selectedAddressFromCart?._id != null
            ? selectedAddressFromCart._id
            : null;
        const id = fromCartId ?? defaultAddr?._id ?? list?.[0]?._id;
        const cartParams = { limit: 100 };
        if (id) cartParams.addressId = id;
        debugLog("[Checkout] REQ cartService.my (init):", cartParams);
        return cartService.my(cartParams);
      })
      .then((res) => {
        debugLog("[Checkout] RES cartService.my (init):", res?.data);
        const data = res?.data?.data ?? res?.data;
        setCartData(data);
        if (data?.items?.length)
          return fetchPriceSummary(
            appliedCouponCode || couponCodeFromCart || null,
          );
      })
      .catch((err) =>
        setError(
          err?.response?.data?.message ??
            err?.message ??
            "Failed to load checkout",
        ),
      )
      .finally(() => setLoading(false));
  }, [isAuthenticated]);

  useEffect(() => {
    fetchWalletBalance();
  }, [fetchWalletBalance]);

  useEffect(() => {
    if (addresses.length === 0 || selectedAddress != null) return;
    const defaultOrFirst = addresses.find((a) => a.isDefault) ?? addresses[0];
    debugLog(
      "[Checkout] address sync: set default/first",
      defaultOrFirst?._id,
    );
    if (defaultOrFirst) setSelectedAddress(defaultOrFirst);
  }, [addresses, selectedAddress]);

  useEffect(() => {
    if (!isAuthenticated || !addressId) return;
    const params = { limit: 100, addressId };
    debugLog("[Checkout] REQ cartService.my (addressId changed):", params);
    cartService
      .my(params)
      .then((res) => {
        debugLog(
          "[Checkout] RES cartService.my (addressId changed):",
          res?.data,
        );
        const data = res?.data?.data ?? res?.data;
        setCartData(data);
        if (data?.items?.length) fetchPriceSummary(appliedCouponCode || null);
      })
      .catch(() => {});
  }, [addressId, isAuthenticated]);

  useEffect(() => {
    debugLog("[Checkout] pincode effect", { pincode });
    if (!pincode || !String(pincode).trim()) {
      setDeliveryOptionsFromPincode([]);
      return;
    }
    const pincodeStr = String(pincode).trim();
    debugLog("[Checkout] REQ deliveryService.checkByPincode:", {
      pincode: pincodeStr,
    });
    deliveryService
      .checkByPincode(pincodeStr)
      .then((res) => {
        debugLog(
          "[Checkout] RES deliveryService.checkByPincode:",
          res?.data,
        );
        const data = res?.data?.data ?? res?.data;
        const options = data?.deliveryOptions ?? [];
        setDeliveryOptionsFromPincode(Array.isArray(options) ? options : []);
      })
      .catch(() => setDeliveryOptionsFromPincode([]));
  }, [pincode]);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    cartChargesService
      .getActive()
      .then((res) => {
        if (cancelled) return;
        const list =
          res?.data?.data?.data ?? res?.data?.data ?? res?.data?.items ?? res?.data ?? [];
        debugLog("[Checkout] cartCharges fetched:", list);
        setActiveCartCharges(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        debugError("[Checkout] cartCharges error:", err?.message);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  useEffect(() => {
    if (!cartData?.items?.length || !isAuthenticated) return;
    fetchPriceSummary(
      appliedCouponCode || null,
      paymentMode,
      useWalletForOnline,
    );
  }, [
    cartData?.items?.length,
    appliedCouponCode,
    isAuthenticated,
    paymentMode,
    useWalletForOnline,
    donationEnabled,
    donationAmount,
    donationPresetUsed,
    fetchPriceSummary,
  ]);

  const cartSubTotalForCoupon =
    cartData?.summary?.subTotal ?? priceSummary?.summary?.subTotal ?? 0;

  useEffect(() => {
    if (!isAuthenticated || !cartData?.items?.length) return;
    if (appliedCouponCode || autoCouponDismissed || paymentMode === "COD")
      return;
    debugLog("[Checkout][AutoCoupon] checking auto-included coupon", {
      paymentMode,
      cartSubTotalForCoupon,
      appliedCouponCode,
      autoCouponDismissed,
    });
    fetchAvailableCoupons()
      .then((coupons) => {
        debugLog(
          "[Checkout][AutoCoupon] available coupons count (raw):",
          coupons?.length ?? 0,
        );
        const autoCoupon = coupons.find(
          (c) =>
            c?.isAutoIncluded === true &&
            isCouponApplicable(c, cartSubTotalForCoupon),
        );
        debugLog(
          "[Checkout][AutoCoupon] selected auto coupon:",
          autoCoupon?.code ?? null,
        );
        if (!autoCoupon?.code) return;
        const code = String(autoCoupon.code).trim();
        if (!code) return;
        debugLog("[Checkout][AutoCoupon] applying coupon:", code);
        setAutoIncludedCouponCode(code);
        setCouponInput(code);
        setCouponError(null);
        setAutoCouponReconciling(true);
        fetchPriceSummary(code, paymentMode)
          .then(() => fetchCart())
          .then(() => fetchPriceSummary(code, paymentMode))
          .then((latestSummaryData) => {
            if (isCouponAppliedInSummary(latestSummaryData, code)) {
              setAppliedCouponCode(code);
              setCouponError(null);
              return;
            }
            // Avoid showing "applied" UI if backend did not apply it.
            setAppliedCouponCode(null);
            setAppliedCouponMeta(null);
            setCouponInput("");
            setAutoCouponDismissed(true);
          })
          .catch(() => {
            setAppliedCouponCode(null);
            setAppliedCouponMeta(null);
            setCouponInput("");
            setAutoCouponDismissed(true);
          })
          .finally(() => {
            setAutoCouponReconciling(false);
          });
      })
      .catch(() => {});
  }, [
    isAuthenticated,
    cartData?.items?.length,
    appliedCouponCode,
    autoCouponDismissed,
    paymentMode,
    fetchPriceSummary,
  ]);

  // Fetch available coupons count on mount for banner and count display
  useEffect(() => {
    if (!isAuthenticated) return;
    fetchAvailableCoupons()
      .then((list) => {
        const normalCoupons = (Array.isArray(list) ? list : []).filter((c) => {
          if (c?.isInfluencer) return false;
          if (c?.isVisible === false) return false;
          if (paymentMode === "COD" && c?.isAutoIncluded === true) return false;
          return true;
        });
        setAvailableCoupons(normalCoupons);
      })
      .catch(() => {});
  }, [isAuthenticated, fetchAvailableCoupons, paymentMode]);

  // Preload payment scripts when user selects a gateway
  useEffect(() => {
    if (paymentMode === PAYMENT_MODES.RAZORPAY) {
      loadRazorpayScript().catch(() => {});
    }
    // Pay later disabled
    // if (paymentMode === PAYMENT_MODES.NIMBLE) {
    //   preloadNimbleCheckout().catch(() => {})
    // }
  }, [paymentMode]);

  const clearPaymentConfirmation = useCallback(() => {
    if (pollingIntervalRef.current) {
      clearInterval(pollingIntervalRef.current);
      pollingIntervalRef.current = null;
    }
    setCheckingPaymentStatus(false);
    setStatusMessage(null);
    setPlaceOrderLoading(false);
  }, []);

  // Clear polling on unmount
  useEffect(() => {
    return () => {
      if (pollingIntervalRef.current) {
        debugLog("[Checkout] unmount: clear polling interval");
        clearInterval(pollingIntervalRef.current);
        pollingIntervalRef.current = null;
      }
    };
  }, []);

  const handleApplyCoupon = async () => {
    const code = couponInput?.trim();
    if (!code) return;
    if (
      autoIncludedCouponCode &&
      code.toUpperCase() !== autoIncludedCouponCode.toUpperCase()
    ) {
      setAutoCouponDismissed(true);
    }
    setCouponError(null);

    try {
      let validateError = null;
      try {
        const valRes = await couponsService.validate(code);
        const couponData = valRes?.data?.data ?? valRes?.data;
        if (couponData) {
          const now = new Date();
          if (couponData.expiryDate) {
            const exp = new Date(couponData.expiryDate);
            if (!Number.isNaN(exp.getTime()) && exp < now) {
              validateError = "Coupon has expired";
            }
          }
          if (couponData.startDate) {
            const start = new Date(couponData.startDate);
            if (!Number.isNaN(start.getTime()) && start > now) {
              validateError = "Coupon is not active yet";
            }
          }
          const minCart = couponData.minCartValue ?? 0;
          const cartSubTotal =
            cartData?.summary?.subTotal ?? priceSummary?.summary?.subTotal ?? 0;
          if (minCart > 0 && cartSubTotal < minCart) {
            validateError = `Minimum cart value of Rs. ${minCart} required for this coupon`;
          }
          if (couponData.isAvailable === false) {
            validateError = couponData.message || "Invalid coupon code";
          }
        }
      } catch (valErr) {
        validateError = valErr?.response?.data?.message || "Invalid coupon code";
      }

      if (validateError) {
        setAppliedCouponCode(null);
        setAppliedCouponMeta(null);
        setCouponError(validateError);
        await fetchPriceSummary(null, paymentMode);
        return;
      }

      const summaryRes = await fetchPriceSummary(code, paymentMode);
      if (isCouponAppliedInSummary(summaryRes, code)) {
        setAppliedCouponCode(code);
        const selected = availableCoupons.find(
          (c) =>
            String(c?.code ?? "").toUpperCase() === String(code).toUpperCase(),
        );
        setAppliedCouponMeta(selected ?? null);
        setCouponError(null);
      } else {
        const summaryForError =
          summaryRes?.cartSummary?.summary ?? summaryRes?.summary ?? {};
        setAppliedCouponCode(null);
        setAppliedCouponMeta(null);
        setCouponError(
          summaryForError?.couponError || "Invalid coupon or coupon expired",
        );
        await fetchPriceSummary(null, paymentMode);
      }
    } catch (err) {
      setAppliedCouponCode(null);
      setAppliedCouponMeta(null);
      const msg =
        err?.response?.data?.message ??
        err?.message ??
        "Invalid coupon or coupon expired";
      setCouponError(msg);
      await fetchPriceSummary(null, paymentMode);
    }
  };

  const handleRemoveCoupon = () => {
    debugLog("[Checkout][Coupon] remove clicked", {
      appliedCouponCode,
      autoIncludedCouponCode,
    });
    if (
      appliedCouponCode &&
      autoIncludedCouponCode &&
      String(appliedCouponCode).toUpperCase() ===
        String(autoIncludedCouponCode).toUpperCase()
    ) {
      debugLog("[Checkout][AutoCoupon] user dismissed auto-included coupon");
      setAutoCouponDismissed(true);
    }
    setAppliedCouponCode(null);
    setAppliedCouponMeta(null);
    setCouponInput("");
    setCouponError(null);
    fetchPriceSummary(null, paymentMode)
      .then(() => fetchCart())
      .then(() => fetchPriceSummary(null, paymentMode))
      .catch(() => {});
  };

  const openCouponModal = () => {
    setCouponModalOpen(true);
    setLoadingCoupons(true);
    setAvailableCoupons([]);
    fetchAvailableCoupons()
      .then((list) => {
        const normalCoupons = list.filter((c) => {
          if (c?.isInfluencer) return false;
          if (c?.isVisible === false) return false;
          if (paymentMode === "COD" && c?.isAutoIncluded === true) return false;
          return true;
        });
        setAvailableCoupons(normalCoupons);
        const autoCoupon = list.find(
          (c) => c?.isAutoIncluded === true && c?.code,
        );
        setAutoIncludedCouponCode(autoCoupon?.code ?? null);
      })
      .catch(() => setAvailableCoupons([]))
      .finally(() => setLoadingCoupons(false));
  };

  const handleApplyCouponFromModal = async (code) => {
    if (!code) return;
    if (
      autoIncludedCouponCode &&
      code.toUpperCase() !== autoIncludedCouponCode.toUpperCase()
    ) {
      setAutoCouponDismissed(true);
    }
    setCouponInput(code);
    setCouponError(null);
    setCouponModalOpen(false);

    try {
      const summaryRes = await fetchPriceSummary(code, paymentMode);
      if (isCouponAppliedInSummary(summaryRes, code)) {
        setAppliedCouponCode(code);
        const selected = availableCoupons.find(
          (c) =>
            String(c?.code ?? "").toUpperCase() === String(code).toUpperCase(),
        );
        setAppliedCouponMeta(selected ?? null);
        setCouponError(null);
      } else {
        const summaryForError =
          summaryRes?.cartSummary?.summary ?? summaryRes?.summary ?? {};
        setAppliedCouponCode(null);
        setAppliedCouponMeta(null);
        setCouponError(
          summaryForError?.couponError || "Invalid coupon or coupon expired",
        );
        await fetchPriceSummary(null, paymentMode);
      }
    } catch (err) {
      setAppliedCouponCode(null);
      setAppliedCouponMeta(null);
      const msg =
        err?.response?.data?.message ??
        err?.message ??
        "Invalid coupon or coupon expired";
      setCouponError(msg);
      await fetchPriceSummary(null, paymentMode);
    }
  };

  useEffect(() => {
    if (!appliedCouponCode || appliedCouponMeta) return;
    fetchAvailableCoupons()
      .then((list) => {
        const matched = list.find(
          (c) =>
            String(c?.code ?? "")
              .trim()
              .toUpperCase() === String(appliedCouponCode).trim().toUpperCase(),
        );
        if (matched) setAppliedCouponMeta(matched);
      })
      .catch(() => {});
  }, [appliedCouponCode, appliedCouponMeta, fetchAvailableCoupons]);

  const openAddressForm = () => {
    debugLog("[Checkout] openAddressForm");
    setAddressFormError(null);
    setAddressFormPhoneError(null);
    setAddressFormPincodeError(null);
    setEditingAddressId(null);
    lastAddressFormPinRef.current = null;
    const loginPhone =
      addresses.length === 0 ? getLoginPhoneForAddress(user) : "";
    setAddressForm({
      name: "",
      phoneNumber: loginPhone,
      addressLine: "",
      city: "",
      state: "",
      pinCode: "",
      addressType: "HOME",
      isDefault: addresses.length === 0,
    });
    setAddressFormOpen(true);
  };

  const openEditAddressForm = (addr) => {
    if (!addr?._id) return;
    debugLog("[Checkout] openEditAddressForm", { addressId: addr._id });
    setAddressFormError(null);
    setAddressFormPhoneError(null);
    setAddressFormPincodeError(null);
    setEditingAddressId(addr._id);
    const pin = addr.pinCode != null ? String(addr.pinCode) : "";
    lastAddressFormPinRef.current = pin.replace(/\D/g, "").slice(0, 6) || null;
    setAddressForm({
      name: addr.name ?? "",
      phoneNumber: sanitizeAddressPhoneInput(addr.phoneNumber ?? ""),
      addressLine: addr.addressLine ?? "",
      city: addr.city ?? "",
      state: addr.state ?? "",
      pinCode: pin,
      addressType: addr.addressType === "OFFICE" ? "WORK" : (addr.addressType || "HOME"),
      isDefault: !!addr.isDefault,
    });
    setAddressFormOpen(true);
  };

  const handleAddressFormChange = (field, value) => {
    setAddressForm((prev) => ({ ...prev, [field]: value }));
    if (field === "phoneNumber") setAddressFormPhoneError(null);
    if (field === "pinCode") setAddressFormPincodeError(null);
  };

  // Address form pincode validation & city/state autofill
  useEffect(() => {
    if (!addressFormOpen) return;
    const pin = String(addressForm.pinCode || '').replace(/\D/g, '').slice(0, 6);
    if (pin.length !== 6) {
      if (pin.length > 0 && pin.length < 6) {
        setAddressFormPincodeError(null);
      }
      return;
    }
    if (lastAddressFormPinRef.current === pin) return;

    let cancelled = false;
    setAddressFormPinLoading(true);
    setAddressFormPincodeError(null);

    (async () => {
      try {
        const pinCheck = await validatePincode(pin);
        if (cancelled) return;
        if (!pinCheck.valid) {
          setAddressFormPincodeError(pinCheck.message || 'Please enter a valid pincode');
          setAddressFormPinLoading(false);
          return;
        }

        lastAddressFormPinRef.current = pin;
        setAddressFormPincodeError(null);

        const city = pinCheck.city || '';
        const state = pinCheck.state || '';

        setAddressForm((prev) => ({
          ...prev,
          city: prev.city?.trim() ? prev.city : (city || prev.city),
          state: prev.state?.trim() ? prev.state : (state || prev.state),
        }));
      } catch {
        // ignore
      } finally {
        if (!cancelled) setAddressFormPinLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [addressFormOpen, addressForm.pinCode]);

  const handleAddressFormSubmit = async (e) => {
    e.preventDefault();
    debugLog("[Checkout] handleAddressFormSubmit");
    setAddressFormError(null);
    setAddressFormPhoneError(null);
    setAddressFormPincodeError(null);
    const pin = String(addressForm.pinCode || "")
      .trim()
      .replace(/\D/g, "");
    const phoneDigits = sanitizeAddressPhoneInput(addressForm.phoneNumber);
    if (phoneDigits !== addressForm.phoneNumber) {
      setAddressForm((prev) => ({ ...prev, phoneNumber: phoneDigits }));
    }
    const phoneCheckError = getAddressPhoneInputError(phoneDigits);
    if (phoneCheckError) {
      setAddressFormPhoneError(phoneCheckError);
      window.alert(phoneCheckError);
      return;
    }
    if (shouldConfirmIndianPhoneStartsWith91(phoneDigits)) {
      const ok = window.confirm(ADDRESS_PHONE_91_CONFIRM_MESSAGE);
      if (!ok) {
        setAddressFormPhoneError(
          "Please check the number. If +91 was already added, enter only your 10-digit mobile.",
        );
        return;
      }
    }
    if (
      !addressForm.name?.trim() ||
      !phoneDigits ||
      !addressForm.addressLine?.trim() ||
      !addressForm.city?.trim() ||
      !addressForm.state?.trim() ||
      !pin
    ) {
      debugLog("[Checkout] handleAddressFormSubmit: validation failed");
      setAddressFormError(
        "Please fill name, phone number, address, city, state and pincode.",
      );
      if (!phoneDigits) setAddressFormPhoneError("Phone number is required.");
      return;
    }

    if (pin.length !== 6) {
      const msg = "Please enter a valid pincode";
      setAddressFormError(msg);
      setAddressFormPincodeError(msg);
      window.alert(msg);
      return;
    }

    setAddressFormLoading(true);

    const pinCheck = await validatePincode(pin);
    if (!pinCheck.valid) {
      const msg = "Please enter a valid pincode";
      setAddressFormError(msg);
      setAddressFormPincodeError(msg);
      window.alert(msg);
      setAddressFormLoading(false);
      return;
    }

    try {
      const payload = {
        name: addressForm.name.trim(),
        phoneNumber: phoneDigits,
        countryCode: INDIA_PHONE_CODE,
        addressLine: addressForm.addressLine.trim(),
        city: addressForm.city.trim(),
        state: addressForm.state.trim(),
        pinCode: parseInt(pin, 10) || 0,
        addressType: addressForm.addressType || "HOME",
        isDefault: !!addressForm.isDefault,
      };
      if (payload.pinCode <= 0) {
        debugLog("[Checkout] handleAddressFormSubmit: invalid pincode");
        const msg = "Please enter a valid pincode";
        setAddressFormError(msg);
        setAddressFormPincodeError(msg);
        setAddressFormLoading(false);
        return;
      }
      if (editingAddressId) {
        debugLog("[Checkout] REQ addressService.update:", {
          id: editingAddressId,
          payload,
        });
        await addressService.update(editingAddressId, payload);
        const list = await refetchAddresses();
        const updated =
          list?.find((a) => String(a._id ?? "") === String(editingAddressId)) ??
          null;
        if (updated) setSelectedAddress(updated);
        trackEvent({
          eventType: "address_updated",
          addressId: String(editingAddressId),
        });
      } else {
        debugLog("[Checkout] REQ addressService.create:", payload);
        const res = await addressService.create(payload);
        debugLog("[Checkout] RES addressService.create:", res?.data);
        const newAddr = res?.data?.data ?? res?.data;
        const list = await refetchAddresses();
        if (newAddr?._id) setSelectedAddress(newAddr);
        else if (list?.length) setSelectedAddress(list[list.length - 1]);
        trackEvent({
          eventType: "checkout_address_added",
          addressId: newAddr?._id ? String(newAddr._id) : undefined,
        });
        trackEvent({
          eventType: "address_added",
          addressId: newAddr?._id ? String(newAddr._id) : undefined,
        });
      }
      setEditingAddressId(null);
      setAddressFormOpen(false);
      if (cartData?.items?.length) fetchPriceSummary(appliedCouponCode || null);
    } catch (err) {
      debugLog(
        "[Checkout] ERR addressService.create:",
        err?.response?.data ?? err?.message,
      );
      const msg =
        err?.response?.data?.message ??
        err?.message ??
        "Failed to add address.";
      setAddressFormError(msg);
    } finally {
      setAddressFormLoading(false);
    }
  };

  const handlePlaceOrderClick = () => {
    const check = validateDeliveryAddress(selectedAddress);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    setError(null);
    setAddressConfirmOpen(true);
  };

  const handlePlaceOrder = async () => {
    setAddressConfirmOpen(false);
    const addressCheck = validateDeliveryAddress(selectedAddress);
    if (!addressCheck.valid) {
      setError(addressCheck.error);
      return;
    }
    trackPixelAddPaymentInfo({
      value: Number(finalPayable || 0),
      currency: "INR",
      contents: items.map((item) => ({
        id: item.itemId?._id,
        quantity: item.quantity,
        price: item.unitPrice,
      })),
    });
    debugLog("[Checkout] handlePlaceOrder", {
      paymentMode,
      useWalletForOnline,
      addressId: selectedAddress?._id,
    });
    setPlaceOrderLoading(true);
    setError(null);
    setStockIssueKeys([]);
    const addressId = selectedAddress._id;
    const couponCode = appliedCouponCode?.trim() || undefined;

    try {
      const donationBody = buildDonationOrderBody({
        donationEnabled,
        donationAmount,
        donationPresetUsed,
      });
      if (!donationBody) {
        setError(`Enter a valid donation amount (0–${DONATION_MAX_AMOUNT}).`);
        setPlaceOrderLoading(false);
        return;
      }

      if (paymentMode === "COD") {
        const createReq = {
          addressId,
          paymentMode: "COD",
          couponCode,
          giftItemId: selectedGift?._id || undefined,
          ...donationBody,
          ...orderAttributionField(),
        };
        debugLog("[Checkout] REQ orderService.create (COD):", createReq);
        const res = await orderService.create(createReq);
        debugLog("[Checkout] RES orderService.create (COD):", res?.data);
        const data = res?.data?.data ?? res?.data;
        const order = data?.order ?? data;
        const orderId = order?.orderId;
        trackEvent({
          eventType: "order_placed",
          orderId: orderId ? String(orderId) : undefined,
          paymentMode: "COD",
          cartValue: finalPayable != null ? Number(finalPayable) : undefined,
          currency: "INR",
        });
        debugLog(
          "[Checkout] COD success, refetch cart and navigate to thank-you:",
          orderId,
        );
        refetchCart();
        navigateToThankYou(navigate, {
          orderId,
          paymentMode: PAYMENT_MODES.COD,
          value: getServerOrderValue(order),
          items,
        });
        return;
      }

      // RAZORPAY: create-order via payment API → open Razorpay → verify-payment on success;
      // on modal_close without success, poll order-status until SUCCESS/CONFIRMED or timeout.
      if (paymentMode === "RAZORPAY") {
        paymentSuccessHandledRef.current = false;
        const walletAmountToUse = useWalletForOnline
          ? Math.max(0, Number(walletBalance || 0))
          : 0;
        const createReq = {
          addressId,
          paymentMode: "RAZORPAY",
          couponCode,
          useWallet: useWalletForOnline,
          walletAmountToUse: useWalletForOnline ? walletAmountToUse : undefined,
          giftItemId: selectedGift?._id || undefined,
          ...donationBody,
          ...orderAttributionField(),
        };
        debugLog(
          "[Checkout] REQ paymentService.createOrder (PREPAID):",
          createReq,
        );
        const res = await paymentService.createOrder(createReq);
        debugLog(
          "[Checkout] RES paymentService.createOrder (PREPAID):",
          res?.data,
        );
        const data = res?.data?.data ?? res?.data;
        const order = data?.order ?? data;
        const razorpayPayload = data?.razorpay;
        const businessOrderId = order?.orderId;

        const completePrepaidSuccess = () => {
          if (paymentSuccessHandledRef.current) return;
          paymentSuccessHandledRef.current = true;
          trackEvent({
            eventType: "payment_success",
            orderId: businessOrderId ? String(businessOrderId) : undefined,
            paymentMode: "RAZORPAY",
            cartValue:
              finalPayable != null ? Number(finalPayable) : undefined,
            currency: "INR",
            meta: useWalletForOnline ? { paidViaWallet: true } : undefined,
          });
          trackEvent({
            eventType: "order_placed",
            orderId: businessOrderId ? String(businessOrderId) : undefined,
            paymentMode: "RAZORPAY",
            cartValue:
              finalPayable != null ? Number(finalPayable) : undefined,
            currency: "INR",
          });
          refetchCart();
          navigateToThankYou(navigate, {
            orderId: businessOrderId,
            paymentMode: PAYMENT_MODES.RAZORPAY,
            value: getServerOrderValue(order),
            items,
          });
          setPlaceOrderLoading(false);
          setCheckingPaymentStatus(false);
          setStatusMessage(null);
        };

        trackEvent({
          eventType: "payment_initiated",
          orderId: businessOrderId ? String(businessOrderId) : undefined,
          paymentMode: "RAZORPAY",
          cartValue: finalPayable != null ? Number(finalPayable) : undefined,
          currency: "INR",
        });
        debugLog(
          "[Checkout] razorpayPayload (amount in rupees for frontend):",
          razorpayPayload,
        );

        const needsRazorpay = requiresRazorpayCheckout({
          razorpayPayload,
          useWallet: useWalletForOnline,
          finalPayable,
        });

        if (!needsRazorpay) {
          debugLog(
            "[Checkout] skip Razorpay (wallet-only or zero remaining amount)",
            { businessOrderId, useWalletForOnline, finalPayable },
          );
          if (isCreateOrderResponseSettled(data) || isCreateOrderResponseSettled(order)) {
            completePrepaidSuccess();
            return;
          }
          if (businessOrderId) {
            setStatusMessage("Confirming your order…");
            setCheckingPaymentStatus(true);
            const pollResult = await pollUntilOrderSettled(
              async (orderId) => {
                const statusRes = await paymentService.getOrderStatus(orderId);
                return statusRes?.data?.data ?? statusRes?.data;
              },
              businessOrderId,
              {
                intervalMs: POLL_INTERVAL_MS,
                maxAttempts: useWalletForOnline ? 15 : 8,
                onAttempt: (attempt, max) => {
                  setStatusMessage(`Confirming order (${attempt}/${max})…`);
                },
              },
            );
            setCheckingPaymentStatus(false);
            setStatusMessage(null);
            if (pollResult.ok) {
              completePrepaidSuccess();
              return;
            }
            if (pollResult.reason === "failed") {
              navigateToOrderFailed(navigate, {
                orderId: businessOrderId,
                paymentMode: PAYMENT_MODES.RAZORPAY,
                reason: "payment_failed",
                value: finalPayable,
              });
              setPlaceOrderLoading(false);
              return;
            }
            if (useWalletForOnline) {
              debugLog(
                "[Checkout] wallet-only order: create succeeded, treating as success",
                pollResult.reason,
              );
              completePrepaidSuccess();
              return;
            }
          }
          setError("Payment setup failed. Please try again.");
          setPlaceOrderLoading(false);
          return;
        }

        if (!razorpayPayload?.orderId || !razorpayPayload?.keyId) {
          debugLog(
            "[Checkout] RAZORPAY: missing orderId or keyId in payload",
          );
          setError("Payment setup failed. Please try again.");
          setPlaceOrderLoading(false);
          return;
        }
        try {
          await loadRazorpayScript();
        } catch (scriptErr) {
          debugLog("[Checkout] loadRazorpayScript failed:", scriptErr);
          setError(
            "Unable to open payment. Check pop-up blocker or try again.",
          );
          setPlaceOrderLoading(false);
          return;
        }
        const amountInPaise = getRazorpayAmountInPaise(razorpayPayload);
        debugLog(
          "[Checkout] Razorpay open options: amount (paise)=",
          amountInPaise,
          "amount (rupees)=",
          razorpayPayload.amount,
        );

        const handlePaymentSuccess = async function (response) {
          if (paymentSuccessHandledRef.current) return;
          paymentSuccessHandledRef.current = true;
          debugLog("[Checkout] Razorpay payment.success callback fired", {
            razorpay_order_id: response?.razorpay_order_id,
            razorpay_payment_id: response?.razorpay_payment_id,
          });
          const verifyReq = {
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          };
          setLastVerifyError(null);
          setLastVerifyPayload(verifyReq);
          debugLog("[Checkout] REQ paymentService.verifyPayment:", {
            ...verifyReq,
            razorpay_signature: "(redacted)",
          });
          try {
            const verifyRes = await paymentService.verifyPayment(verifyReq);
            debugLog(
              "[Checkout] RES paymentService.verifyPayment:",
              verifyRes?.data,
            );
            trackEvent({
              eventType: "payment_success",
              orderId: businessOrderId ? String(businessOrderId) : undefined,
              paymentMode: "RAZORPAY",
              cartValue:
                finalPayable != null ? Number(finalPayable) : undefined,
              currency: "INR",
            });
            trackEvent({
              eventType: "order_placed",
              orderId: businessOrderId ? String(businessOrderId) : undefined,
              paymentMode: "RAZORPAY",
              cartValue:
                finalPayable != null ? Number(finalPayable) : undefined,
              currency: "INR",
            });
            refetchCart();
            debugLog(
              "[Checkout] verifyPayment success, navigate to thank-you:",
              businessOrderId,
            );
            navigateToThankYou(navigate, {
              orderId: businessOrderId,
              paymentMode: PAYMENT_MODES.RAZORPAY,
              value: getServerOrderValue(order),
              items,
            });
          } catch (verifyErr) {
            debugLog(
              "[Checkout] ERR paymentService.verifyPayment:",
              verifyErr?.response?.data ?? verifyErr?.message,
            );
            trackEvent({
              eventType: "payment_failed",
              orderId: businessOrderId ? String(businessOrderId) : undefined,
              paymentMode: "RAZORPAY",
              cartValue:
                finalPayable != null ? Number(finalPayable) : undefined,
              currency: "INR",
              meta: {
                reason:
                  verifyErr?.response?.data?.message ??
                  verifyErr?.message ??
                  "verify_failed",
              },
            });
            const msg =
              verifyErr?.response?.data?.message ??
              verifyErr?.message ??
              "Payment verification failed.";
            setLastVerifyError(msg);
            setLastVerifyPayload(verifyReq);
            navigateToOrderFailed(navigate, {
              orderId: businessOrderId,
              paymentMode: PAYMENT_MODES.RAZORPAY,
              reason: "verification_failed",
              message: msg,
              value: finalPayable,
            });
          } finally {
            setPlaceOrderLoading(false);
          }
        };

        const options = {
          key: razorpayPayload.keyId,
          amount: amountInPaise,
          currency: razorpayPayload.currency || "INR",
          order_id: razorpayPayload.orderId,
          name: "Khush",
          handler: handlePaymentSuccess,
          modal: {
            ondismiss: () => {
              debugLog("[Checkout] Razorpay modal closed via ondismiss", {
                paymentSuccessHandled: paymentSuccessHandledRef.current,
                businessOrderId,
              });
              setPlaceOrderLoading(false);
              if (paymentSuccessHandledRef.current || !businessOrderId) {
                debugLog(
                  "[Checkout] ondismiss: skip polling (already success or no orderId)",
                );
                return;
              }
              setError(null);
              setLastVerifyError(null);
              setStatusMessage("Checking payment status…");
              setCheckingPaymentStatus(true);
              debugLog(
                "[Checkout] ondismiss: start polling order-status for",
                businessOrderId,
              );
              if (pollingIntervalRef.current) {
                clearInterval(pollingIntervalRef.current);
                pollingIntervalRef.current = null;
              }
              let attempts = 0;
              pollingIntervalRef.current = setInterval(async () => {
                attempts += 1;
                debugLog(
                  "[Checkout] polling getOrderStatus attempt",
                  attempts,
                  businessOrderId,
                );
                // Show user which retry attempt we are on (1–5)
                if (attempts <= 5) {
                  setStatusMessage(
                    `Retry ${attempts}/5: checking payment status…`,
                  );
                }
                try {
                  const statusRes =
                    await paymentService.getOrderStatus(businessOrderId);
                  const statusData = statusRes?.data?.data ?? statusRes?.data;
                  const pStatus = statusData?.payment?.status;
                  const ordStatus = statusData?.status;
                  debugLog("[Checkout] getOrderStatus response:", {
                    attempts,
                    pStatus,
                    ordStatus,
                    statusData,
                  });
                  if (isOrderPaymentFailed(statusData)) {
                    if (pollingIntervalRef.current) {
                      clearInterval(pollingIntervalRef.current);
                      pollingIntervalRef.current = null;
                    }
                    setCheckingPaymentStatus(false);
                    setStatusMessage(null);
                    navigateToOrderFailed(navigate, {
                      orderId: businessOrderId,
                      paymentMode: PAYMENT_MODES.RAZORPAY,
                      reason:
                        String(ordStatus || "").toUpperCase() === "CANCELLED"
                          ? "payment_cancelled"
                          : "payment_failed",
                      value: finalPayable,
                    });
                    return;
                  }
                  if (isOrderPaymentSettled(statusData)) {
                    if (pollingIntervalRef.current) {
                      clearInterval(pollingIntervalRef.current);
                      pollingIntervalRef.current = null;
                    }
                    setCheckingPaymentStatus(false);
                    setStatusMessage(null);
                    paymentSuccessHandledRef.current = true;
                    refetchCart();
                    debugLog(
                      "[Checkout] polling: settled, navigate to thank you:",
                      businessOrderId,
                    );
                    navigateToThankYou(navigate, {
                      orderId: businessOrderId,
                      paymentMode: PAYMENT_MODES.RAZORPAY,
                      value: getServerOrderValue(order),
                      items,
                    });
                    return;
                  }
                  // If payment stays pending/created for first few checks, stop early and allow retry
                  if (
                    attempts >= 5 &&
                    !useWalletForOnline &&
                    (pStatus === "PENDING" || !pStatus) &&
                    (ordStatus === "CREATED" || !ordStatus)
                  ) {
                    if (pollingIntervalRef.current) {
                      clearInterval(pollingIntervalRef.current);
                      pollingIntervalRef.current = null;
                    }
                    setCheckingPaymentStatus(false);
                    setStatusMessage(null);
                    debugLog(
                      "[Checkout] polling: still PENDING/CREATED after few attempts, stop and allow retry",
                    );
                    navigateToOrderFailed(navigate, {
                      orderId: businessOrderId,
                      paymentMode: PAYMENT_MODES.RAZORPAY,
                      reason: "payment_incomplete",
                      value: finalPayable,
                    });
                    return;
                  }
                } catch (err) {
                  debugLog(
                    "[Checkout] getOrderStatus error:",
                    err?.response?.status,
                    err?.response?.data ?? err?.message,
                  );
                  if (err?.response?.status === 404) {
                    if (pollingIntervalRef.current) {
                      clearInterval(pollingIntervalRef.current);
                      pollingIntervalRef.current = null;
                    }
                    setCheckingPaymentStatus(false);
                    setStatusMessage(
                      "Order not found. Check My Orders or contact support.",
                    );
                    debugLog("[Checkout] polling: 404, stop");
                    return;
                  }
                }
                if (attempts >= POLL_MAX_ATTEMPTS) {
                  if (pollingIntervalRef.current) {
                    clearInterval(pollingIntervalRef.current);
                    pollingIntervalRef.current = null;
                  }
                  setCheckingPaymentStatus(false);
                  setStatusMessage(
                    "If you were charged, the order will appear in My Orders shortly.",
                  );
                  debugLog("[Checkout] polling: max attempts reached, stop");
                }
              }, POLL_INTERVAL_MS);
            },
          },
        };
        const rzp = new window.Razorpay(options);
        rzp.on("payment.failed", (response) => {
          debugLog("[Checkout] Razorpay payment.failed", response);
          trackEvent({
            eventType: "payment_failed",
            orderId: businessOrderId ? String(businessOrderId) : undefined,
            paymentMode: "RAZORPAY",
            cartValue: finalPayable != null ? Number(finalPayable) : undefined,
            currency: "INR",
            meta: {
              code: response?.error?.code,
              reason: response?.error?.description || "razorpay_failed",
            },
          });
          setPlaceOrderLoading(false);
          navigateToOrderFailed(navigate, {
            orderId: businessOrderId,
            paymentMode: PAYMENT_MODES.RAZORPAY,
            reason: "payment_failed",
            message:
              response?.error?.description ||
              "Payment failed or was cancelled.",
            value: finalPayable,
          });
        });
        debugLog("[Checkout] Razorpay rzp.open()");
        rzp.open();
        return;
      }

      /* Pay later (Nimble / BNPL) — disabled
      if (paymentMode === PAYMENT_MODES.NIMBLE) {
        if (nimbleCheckoutActiveRef.current) {
          debugLog('[Checkout] Nimbbl checkout already open or opening; ignoring duplicate click')
          setPlaceOrderLoading(false)
          return
        }

        const createReq = {
          addressId,
          paymentMode: PAYMENT_MODES.NIMBLE,
          couponCode,
          giftItemId: selectedGift?._id || undefined,
          nimbleReturnUrl: getNimbleReturnUrl(),
          ...orderAttributionField(),
        }
        debugLog('[Checkout] REQ paymentService.createOrder (NIMBLE):', createReq)
        const res = await paymentService.createOrder(createReq)
        const data = res?.data?.data ?? res?.data
        const order = data?.order ?? data
        const nimblePayload = data?.nimble
        const businessOrderId = order?.orderId
        trackEvent({
          eventType: 'payment_initiated',
          orderId: businessOrderId ? String(businessOrderId) : undefined,
          paymentMode: 'NIMBLE',
          cartValue: finalPayable != null ? Number(finalPayable) : undefined,
          currency: 'INR',
        })

        if (nimblePayload?.redirectUrl) {
          assignPaymentRedirectUrl(nimblePayload.redirectUrl)
          return
        }

        if (!nimblePayload?.orderToken) {
          setError('Pay later setup failed. Please try again or choose another method.')
          setPlaceOrderLoading(false)
          return
        }

        const orderAmount = Number(nimblePayload.amount ?? finalPayable ?? 0)
        const belowPayLaterMin = isBelowNimblePayLaterMinimum(orderAmount)
        if (belowPayLaterMin) {
          debugWarn('[Checkout] Order below typical Pay Later minimum; opening Nimbbl checkout anyway.', {
            orderAmount,
            min: NIMBLE_MIN_ORDER_AMOUNT,
          })
        }

        const payLaterHint = belowPayLaterMin
          ? formatNimblePayLaterUnavailableMessage({ amount: orderAmount, payLaterCount: 0 })
          : null

        const stopNimblePolling = () => {
          if (pollingIntervalRef.current) {
            clearInterval(pollingIntervalRef.current)
            pollingIntervalRef.current = null
          }
          setCheckingPaymentStatus(false)
        }

        const handleNimbleCheckoutAborted = (reason = 'cancelled') => {
          debugLog('[Checkout] Nimbbl checkout aborted:', reason)
          stopNimblePolling()
          setError(null)
          setStatusMessage(null)
          setPlaceOrderLoading(false)
        }

        const completeNimbleOrderSuccess = () => {
          stopNimblePolling()
          paymentSuccessHandledRef.current = true
          refetchCart()
          navigateToThankYou(navigate, {
            orderId: businessOrderId,
            paymentMode: PAYMENT_MODES.NIMBLE,
            value: getServerOrderValue(order),
            items,
          })
        }

        const verifyNimbleSuccess = async (response, { keepPollingOnFailure = false } = {}) => {
          if (paymentSuccessHandledRef.current) return true
          nimbleVerifyingRef.current = true

          const verifyBody = buildNimbblVerifyBody(response, {
            nimbleOrderId: nimblePayload.orderId,
            businessOrderId,
          })

          if (!verifyBody.order_id || !verifyBody.transaction_id) {
            debugWarn('[Checkout] Nimbbl callback missing order/transaction ids:', response)
            nimbleVerifyingRef.current = false
            return false
          }

          if (!keepPollingOnFailure) {
            stopNimblePolling()
          }
          setPlaceOrderLoading(true)
          setError(null)
          if (!keepPollingOnFailure) {
            setStatusMessage('Confirming your payment…')
          }

          try {
            debugLog('[Checkout] REQ paymentService.verifyNimblePayment:', verifyBody)
            await paymentService.verifyNimblePayment(verifyBody)
            trackEvent({
              eventType: 'payment_success',
              orderId: businessOrderId ? String(businessOrderId) : undefined,
              paymentMode: 'NIMBLE',
              cartValue: finalPayable != null ? Number(finalPayable) : undefined,
              currency: 'INR',
            })
            trackEvent({
              eventType: 'order_placed',
              orderId: businessOrderId ? String(businessOrderId) : undefined,
              paymentMode: 'NIMBLE',
              cartValue: finalPayable != null ? Number(finalPayable) : undefined,
              currency: 'INR',
            })
            completeNimbleOrderSuccess()
            return true
          } catch (verifyErr) {
            debugError('[Checkout] verifyNimblePayment failed:', verifyErr?.response?.data ?? verifyErr)
            const msg =
              verifyErr?.response?.data?.message ??
              verifyErr?.message ??
              'Payment verification failed.'
            if (!keepPollingOnFailure) {
              setError(msg)
              startNimbleStatusPolling(response)
            }
            return false
          } finally {
            nimbleVerifyingRef.current = false
            setPlaceOrderLoading(false)
          }
        }

        const finishNimblePollingNotCompleted = () => {
          stopNimblePolling()
          setStatusMessage('Payment not completed. You can try again.')
        }

        const startNimbleStatusPolling = (lastCallbackResponse = null) => {
          if (!businessOrderId || paymentSuccessHandledRef.current) return
          if (lastCallbackResponse && isNimbblPaymentCancelled(lastCallbackResponse)) {
            handleNimbleCheckoutAborted('cancelled_callback')
            return
          }
          setError(null)
          setStatusMessage('Confirming your payment with Nimbbl…')
          setCheckingPaymentStatus(true)
          if (pollingIntervalRef.current) clearInterval(pollingIntervalRef.current)
          let attempts = 0
          pollingIntervalRef.current = setInterval(async () => {
            attempts += 1

            if (
              lastCallbackResponse &&
              attempts <= 3 &&
              hasNimbblVerifyPayload(lastCallbackResponse, { nimbleOrderId: nimblePayload.orderId })
            ) {
              const verified = await verifyNimbleSuccess(lastCallbackResponse, {
                keepPollingOnFailure: true,
              })
              if (verified) return
            }

            try {
              const statusRes = await paymentService.getOrderStatus(businessOrderId)
              const statusData = statusRes?.data?.data ?? statusRes?.data
              const pStatus = statusData?.payment?.status
              const ordStatus = statusData?.status
              debugLog('[Checkout] Nimble poll status:', { attempts, pStatus, ordStatus })
              if (pStatus === 'SUCCESS' || ordStatus === 'CONFIRMED') {
                completeNimbleOrderSuccess()
              } else if (
                attempts >= 4 &&
                (pStatus === 'PENDING' || !pStatus) &&
                (ordStatus === 'CREATED' || !ordStatus)
              ) {
                finishNimblePollingNotCompleted()
              } else if (attempts >= NIMBLE_POLL_MAX_ATTEMPTS) {
                finishNimblePollingNotCompleted()
              }
            } catch {
              if (attempts >= NIMBLE_POLL_MAX_ATTEMPTS) {
                finishNimblePollingNotCompleted()
              }
            }
          }, POLL_INTERVAL_MS)
        }

        const releaseNimbleCheckoutLock = () => {
          nimbleCheckoutActiveRef.current = false
        }

        try {
          nimbleCheckoutActiveRef.current = true
          debugLog('[Checkout] Opening Nimbbl Sonic checkout')
          setStatusMessage(
            payLaterHint || 'Complete payment in the Nimbbl window (look for Pay Later / BNPL)'
          )
          await openNimbleCheckout({
            orderToken: nimblePayload.orderToken,
            onSuccess: async (response) => {
              releaseNimbleCheckoutLock()
              await verifyNimbleSuccess(response)
            },
            onFailure: async (response) => {
              releaseNimbleCheckoutLock()
              setPlaceOrderLoading(false)
              debugLog('[Checkout] Nimbbl onFailure:', response)
              if (!shouldPollNimbblOrderStatus(response)) {
                handleNimbleCheckoutAborted('failure_or_cancel')
                return
              }
              const verified = await verifyNimbleSuccess(response)
              if (verified) return
              startNimbleStatusPolling(response)
            },
            onOpened: () => {
              debugLog('[Checkout] Nimbbl checkout UI is visible')
              setPlaceOrderLoading(false)
            },
            onClosed: () => {
              releaseNimbleCheckoutLock()
              setPlaceOrderLoading(false)
              if (!paymentSuccessHandledRef.current && !nimbleVerifyingRef.current) {
                handleNimbleCheckoutAborted('modal_closed')
              }
            },
          })
        } catch (nimbleErr) {
          releaseNimbleCheckoutLock()
          debugLog('[Checkout] Nimble checkout error:', nimbleErr)
          setError(nimbleErr?.message || 'Unable to open pay later checkout.')
          setPlaceOrderLoading(false)
        }
      */
    } catch (err) {
      debugLog(
        "[Checkout] ERR place order:",
        err?.response?.data ?? err?.message,
      );
      const cartItems = cartData?.items ?? [];
      const stockIssue = extractStockIssueFromError(err, cartItems);
      if (stockIssue.isStockError || stockIssue.keys.length > 0) {
        setStockIssueKeys(stockIssue.keys);
        // Refresh cart so availableQuantity / outOfStock flags update.
        try {
          const params = { limit: 100 };
          if (selectedAddress?._id) params.addressId = selectedAddress._id;
          const res = await cartService.my(params);
          const data = res?.data?.data ?? res?.data;
          if (data) setCartData(data);
          refetchCart?.({ addressId: selectedAddress?._id });
        } catch {
          /* keep current cart */
        }
        const named = cartItems
          .filter(
            (row) =>
              isCartRowOutOfStock(row) ||
              rowMatchesStockKeys(row, stockIssue.keys),
          )
          .map(cartRowDisplayName);
        const uniqueNames = [...new Set(named)];
        const detail =
          uniqueNames.length > 0
            ? ` Out of stock: ${uniqueNames.join("; ")}. Remove ${uniqueNames.length === 1 ? "it" : "them"} to continue.`
            : " Remove the out-of-stock item(s) from your order to continue.";
        setError((stockIssue.message || "Some items are out of stock.") + detail);
        setPlaceOrderLoading(false);
        return;
      }
      if (paymentMode === "RAZORPAY") {
        trackEvent({
          eventType: "payment_failed",
          paymentMode: "RAZORPAY",
          cartValue: finalPayable != null ? Number(finalPayable) : undefined,
          currency: "INR",
          meta: {
            reason:
              err?.response?.data?.message ??
              err?.message ??
              "create_order_failed",
          },
        });
      }
      const msg =
        err?.response?.data?.message ??
        err?.message ??
        "Failed to place order.";
      if (paymentMode === "RAZORPAY") {
        navigateToOrderFailed(navigate, {
          paymentMode: PAYMENT_MODES.RAZORPAY,
          reason: "order_create_failed",
          message: msg,
          value: finalPayable,
        });
      } else {
        setError(msg);
      }
    } finally {
      if (paymentMode === "COD") setPlaceOrderLoading(false);
    }
  };

  // Summary from price-summary API (cartSummary.summary)
  const summary =
    priceSummary?.cartSummary?.summary ??
    priceSummary?.summary ??
    priceSummary ??
    {};
  const subTotal = cartData?.summary?.subTotal ?? summary.subTotal ?? 0;
  const coupon = summary.coupon;
  const bindOffers = summary.bindOffers ?? null;
  const couponDiscountFromSummary = Number(coupon?.discountAmount ?? 0);
  const inferredDiscountFromTotals = Math.max(
    0,
    Number(summary.subTotal ?? 0) -
      Number(summary.subTotalAfterDiscount ?? summary.subTotal ?? 0),
  );
  const codCouponDiscountValue = Math.max(
    couponDiscountFromSummary,
    inferredDiscountFromTotals,
  );
  const codCouponOfferLabel =
    appliedCouponMeta?.discountType === "PERCENT"
      ? `${Number(appliedCouponMeta?.discountValue ?? 0)}%`
      : appliedCouponMeta?.discountValue != null
        ? formatRs(Number(appliedCouponMeta.discountValue))
        : null;
  const couponGift = coupon?.gift || null;
  const appliedCouponDisplayText = couponGift
    ? `Free gift: ${couponGift.name}`
    : codCouponDiscountValue > 0
      ? `Discount: -${formatRs(codCouponDiscountValue)}`
      : codCouponOfferLabel
        ? `Offer: ${codCouponOfferLabel}`
        : null;
  const deliverySummary = summary.delivery;
  const walletUsedFromSummary = Number(summary?.wallet?.usedAmount ?? 0);
  const rewardPointsToEarn = Number(
    summary?.rewardPointsPreview?.pointsToEarn ?? 0,
  );
  const chargeAdjustments = adjustSummaryForPaymentModeCharges(summary, paymentMode);
  const chargesList = chargeAdjustments.visibleCharges;
  const applicableCodCharge = useMemo(() => {
    return getApplicableCodCharge({
      charges: summary?.charges ?? [],
      activeCartCharges,
      subTotal: Number(subTotal || 0),
    });
  }, [summary?.charges, activeCartCharges, subTotal]);
  const hasCodCharges = applicableCodCharge > 0;
  const totalGst = summary.gst?.totalGst ?? summary.totalGst ?? 0;
  const taxableAmount = chargeAdjustments.taxableAmount;
  const subTotalAfterDiscount =
    summary.subTotalAfterDiscount ?? summary.subTotal ?? 0;
  const donationIncludedInSummary = Boolean(
    summary.donation?.enabled && Number(summary.donation?.amount) > 0,
  );
  const donationLineAmount = resolveDonationLineAmount({
    summaryDonation: summary.donation,
    rootDonation: getDonationFromApiPayload(
      priceSummary,
      cartData,
      donationFromCartNav ? { donation: donationFromCartNav } : null,
    ),
    donationEnabled,
    donationAmount,
    donationPresetUsed,
  });
  const finalPayable = applyDonationToFinalPayable({
    finalPayable: chargeAdjustments.finalPayable ?? subTotal,
    taxableAmount,
    subTotal,
    donationLineAmount,
    donationIncludedInSummary,
    donationEnabled,
    summaryDonationAmount: Number(summary.donation?.amount) || 0,
  });
  const hasSummaryFromApi = Boolean(
    priceSummary?.cartSummary ?? priceSummary?.summary,
  );

  useEffect(() => {
    if (paymentMode === "COD") {
      autoCouponReconcileAttemptedRef.current = false;
      return;
    }
    if (!appliedCouponCode || !autoIncludedCouponCode || autoCouponDismissed) {
      autoCouponReconcileAttemptedRef.current = false;
      return;
    }
    const appliedCode = String(appliedCouponCode).trim().toUpperCase();
    const autoCode = String(autoIncludedCouponCode).trim().toUpperCase();
    if (!appliedCode || appliedCode !== autoCode) {
      autoCouponReconcileAttemptedRef.current = false;
      return;
    }
    if (!hasSummaryFromApi) return;

    const summaryCouponCode = String(coupon?.code ?? "")
      .trim()
      .toUpperCase();
    const summaryDiscount = Number(coupon?.discountAmount ?? 0);
    const inferredDiscount = Math.max(
      0,
      Number(summary.subTotal ?? 0) -
        Number(summary.subTotalAfterDiscount ?? summary.subTotal ?? 0),
    );
    const hasDiscountApplied = summaryDiscount > 0 || inferredDiscount > 0;
    const summaryHasAppliedCoupon =
      summaryCouponCode === appliedCode || hasDiscountApplied;

    if (summaryHasAppliedCoupon) {
      autoCouponReconcileAttemptedRef.current = false;
      return;
    }

    if (autoCouponReconcileAttemptedRef.current) return;
    autoCouponReconcileAttemptedRef.current = true;
    debugLog(
      "[Checkout][AutoCoupon] reconciling missing initial summary discount for auto coupon:",
      appliedCouponCode,
    );
    setAutoCouponReconciling(true);
    fetchPriceSummary(appliedCouponCode, paymentMode).finally(() => {
      setAutoCouponReconciling(false);
    });
  }, [
    paymentMode,
    appliedCouponCode,
    autoIncludedCouponCode,
    autoCouponDismissed,
    hasSummaryFromApi,
    coupon?.code,
    coupon?.discountAmount,
    summary.subTotal,
    summary.subTotalAfterDiscount,
    fetchPriceSummary,
  ]);

  useEffect(() => {
    const checkoutItems = cartData?.items ?? [];
    if (!isAuthenticated || !checkoutItems.length || initiateCheckoutTrackedRef.current) return;
    initiateCheckoutTrackedRef.current = true;
    trackEvent({ eventType: "begin_checkout" });
  }, [isAuthenticated, cartData?.items?.length]);

  useEffect(() => {
    const id = selectedAddress?._id;
    if (id == null) return;
    if (prevCheckoutAddressIdRef.current === id) return;
    if (prevCheckoutAddressIdRef.current != null) {
      trackEvent({
        eventType: "checkout_address_selected",
        addressId: String(id),
      });
    }
    prevCheckoutAddressIdRef.current = id;
  }, [selectedAddress?._id]);

  useEffect(() => {
    if (prevPaymentModeRef.current === paymentMode) return;
    if (prevPaymentModeRef.current != null) {
      trackEvent({
        eventType: "payment_mode_selected",
        paymentMode,
      });
    }
    prevPaymentModeRef.current = paymentMode;
  }, [paymentMode]);

  const items = cartData?.items ?? [];

  const isRowStockBlocked = useCallback(
    (row) =>
      isCartRowOutOfStock(row) || rowMatchesStockKeys(row, stockIssueKeys),
    [stockIssueKeys],
  );

  const outOfStockRows = useMemo(
    () => items.filter(isRowStockBlocked),
    [items, isRowStockBlocked],
  );

  const hasOutOfStockItem = outOfStockRows.length > 0;

  const handleRemoveCartRow = useCallback(
    async (row) => {
      const sku = row?.variant?.sku ?? row?.sku;
      if (!sku) return;
      setRemovingStockSku(sku);
      try {
        await removeFromCart(sku);
        setStockIssueKeys((prev) =>
          prev.filter(
            (k) =>
              String(k).toLowerCase() !== String(sku).toLowerCase() &&
              String(k).toLowerCase() !==
                String(row?.itemId?.name ?? "").toLowerCase(),
          ),
        );
        const params = { limit: 100 };
        if (selectedAddress?._id) params.addressId = selectedAddress._id;
        const res = await cartService.my(params);
        const data = res?.data?.data ?? res?.data;
        setCartData(data ?? { items: [] });
        refetchCart?.({ addressId: selectedAddress?._id });
        if (data?.items?.length) {
          fetchPriceSummary(appliedCouponCode || null);
        } else {
          setPriceSummary(null);
        }
        setError(null);
      } catch (err) {
        setError(
          err?.response?.data?.message ??
            err?.message ??
            "Failed to remove item from cart.",
        );
      } finally {
        setRemovingStockSku(null);
      }
    },
    [
      removeFromCart,
      selectedAddress?._id,
      refetchCart,
      fetchPriceSummary,
      appliedCouponCode,
    ],
  );

  const deliveryOptions =
    deliveryOptionsFromPincode.length > 0
      ? deliveryOptionsFromPincode
      : (cartData?.deliveryOptions ?? []);

  if (!isAuthenticated) {
    debugLog("[Checkout] render: not authenticated, show sign-in");
    return (
      <div className="min-h-screen bg-gray-50 pt-24 pb-12">
        <div className="container mx-auto px-4 py-16 text-center">
          <h1 className="text-2xl font-bold text-black uppercase">Checkout</h1>
          <p className="mt-2 text-gray-600">Please sign in to checkout.</p>
          <Link
            to={ROUTES.AUTH}
            className="mt-6 inline-block px-6 py-3 bg-black text-white uppercase hover:bg-gray-800 transition-colors"
          >
            Sign in
          </Link>
        </div>
      </div>
    );
  }

  if (loading && !cartData) {
    debugLog("[Checkout] render: loading checkout");
    return (
      <div className="min-h-screen bg-gray-50 pt-24 pb-12">
        <div className="container mx-auto px-4 py-16 text-center">
          <p className="text-gray-600">Loading checkout…</p>
        </div>
      </div>
    );
  }

  if (items.length === 0 && !error) {
    debugLog("[Checkout] render: cart empty");
    return (
      <div className="min-h-screen bg-gray-50 pt-24 pb-12">
        <div className="container mx-auto px-4 py-16 text-center">
          <h1 className="text-2xl font-bold text-black uppercase">
            Your cart is empty
          </h1>
          <p className="mt-2 text-gray-600">
            Add items from the shop to get started.
          </p>
          <Link
            to={ROUTES.SEARCH}
            className="mt-6 inline-block px-6 py-3 bg-black text-white uppercase hover:bg-gray-800 transition-colors"
          >
            Continue shopping
          </Link>
        </div>
      </div>
    );
  }

  debugLog("[Checkout] render: main checkout", {
    itemsCount: items.length,
    paymentMode,
    placeOrderLoading,
    checkingPaymentStatus,
    error: !!error,
    statusMessage: !!statusMessage,
  });
  return (
    <div className="min-h-screen bg-white text-black pt-40 pb-12 font-sans">
      <div className="px-4 md:px-6 lg:px-8">
        {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
        {/* Retry/polling + final "not completed" status as a square modal popup */}
        {statusMessage &&
          !error &&
          (checkingPaymentStatus ||
            /payment not completed/i.test(String(statusMessage))) && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
              <div className="bg-white w-full max-w-[360px] border border-gray-200 shadow-xl">
                <div className="px-5 py-4 border-b border-gray-200 bg-gray-50">
                  <p className="text-sm font-semibold uppercase tracking-wider text-black">
                    Payment status
                  </p>
                </div>
                <div className="p-5">
                  <p className="text-sm text-gray-800">{statusMessage}</p>
                  {checkingPaymentStatus ? (
                    <div className="pt-4 space-y-2">
                      <p className="text-xs text-gray-500">
                        Please don’t refresh this page.
                      </p>
                      <button
                        type="button"
                        onClick={clearPaymentConfirmation}
                        className="w-full border border-gray-300 py-2.5 px-4 text-sm font-semibold uppercase bg-white text-black hover:bg-gray-50 transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="pt-4">
                      <button
                        type="button"
                        onClick={() => setStatusMessage(null)}
                        className="w-full border border-black py-2.5 px-4 text-sm font-semibold uppercase bg-white text-black hover:bg-gray-50 transition-colors"
                      >
                        Close
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        {/* Non-blocking info message (when not polling) */}
        {statusMessage &&
          !checkingPaymentStatus &&
          !error &&
          !/payment not completed/i.test(String(statusMessage)) && (
            <p className="mb-4 text-sm text-gray-700">{statusMessage}</p>
          )}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 lg:gap-10">
          {/* Left column: Order items (read-only, same table as cart) */}
          <div className="lg:col-span-2">
            <div className="md:hidden space-y-3">
              {items.map((row) => {
                const item = row.itemId;
                const name = item?.name ?? "Product";
                const shortDesc = item?.shortDescription ?? "";
                const color = row.variant?.color ?? "";
                const colorHex = row.variant?.hex ?? "";
                const size = row.variant?.size ?? row.variant?.sizeLabel ?? "";
                const imageUrl = row.variant?.imageUrl ?? "";
                const sku = row.variant?.sku;
                const qty = row.quantity ?? 1;
                const unitPrice =
                  row.unitPrice ?? item?.discountedPrice ?? item?.price ?? 0;
                const itemTotal = row.itemTotal ?? unitPrice * qty;
                const selectedDeliveryId =
                  row.selectedDeliveryId?.toString?.() ??
                  row.selectedDeliveryId;
                const selectedOpt = deliveryOptions.find(
                  (d) => (d._id?.toString?.() ?? d._id) === selectedDeliveryId,
                );
                const deliveryLabel =
                  selectedOpt?.deliveryType === "90_MIN"
                    ? "90 MIN DELIVERY"
                    : selectedOpt?.deliveryType === "ONE_DAY"
                      ? "1 DAY DELIVERY"
                      : selectedOpt?.deliveryType || "Standard";
                const productId = item?._id;
                const productPath = productId
                  ? getProductPath(productId, name, shortDesc)
                  : null;
                const isOutOfStock = isRowStockBlocked(row);

                return (
                  <div
                    key={row._id ?? sku}
                    className={`border p-3 bg-white ${
                      isOutOfStock
                        ? "border-red-400 ring-1 ring-red-200"
                        : "border-gray-200"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-[72px] h-[96px] shrink-0 overflow-hidden bg-gray-100 rounded-sm">
                        {productPath ? (
                          <Link
                            to={productPath}
                            className="block w-full h-full"
                          >
                            {imageUrl ? (
                              <img
                                src={imageUrl}
                                alt={name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">
                                No image
                              </div>
                            )}
                          </Link>
                        ) : imageUrl ? (
                          <img
                            src={imageUrl}
                            alt={name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">
                            No image
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        {isOutOfStock ? (
                          <p className="mb-1 inline-flex rounded bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-700">
                            Out of stock
                          </p>
                        ) : null}
                        {productPath ? (
                          <Link
                            to={productPath}
                            className="block hover:underline"
                          >
                            <p className="font-bold text-black uppercase tracking-wide text-sm">
                              {name}
                            </p>
                          </Link>
                        ) : (
                          <p className="font-bold text-black uppercase tracking-wide text-sm">
                            {name}
                          </p>
                        )}
                        <CartItemDescription text={shortDesc} />
                        {(color || size) && (
                          <p className="text-gray-600 text-xs mt-1 normal-case flex items-center gap-1.5 flex-wrap">
                            {color && (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="w-4 h-4 rounded-full shrink-0 border border-gray-300"
                                  style={{
                                    backgroundColor:
                                      /^#([0-9A-Fa-f]{3}){1,2}$/.test(colorHex)
                                        ? colorHex
                                        : "#999",
                                  }}
                                  title={color}
                                  aria-hidden
                                />
                                <span>{color}</span>
                              </span>
                            )}
                            {color && size && (
                              <span className="text-gray-400">|</span>
                            )}
                            {size && <span>Size: {size}</span>}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-3">
                      <div className="inline-flex items-center bg-gray-100 border border-gray-200 rounded-md overflow-hidden">
                        <span className="w-10 h-9 flex items-center justify-center border-x border-gray-200 text-sm bg-white">
                          {qty}
                        </span>
                      </div>
                      <p className="text-sm font-semibold whitespace-nowrap">
                        Rs.{" "}
                        {Number(itemTotal).toLocaleString("en-IN", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </p>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-3">
                      <p className="text-xs uppercase tracking-wide text-gray-600">
                        Delivery:{" "}
                        <span className="text-gray-800">{deliveryLabel}</span>
                      </p>
                      <button
                        type="button"
                        onClick={() => handleRemoveCartRow(row)}
                        disabled={removingStockSku === sku}
                        className={`shrink-0 rounded-md border px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors disabled:opacity-50 ${
                          isOutOfStock
                            ? "border-red-500 bg-red-50 text-red-700 hover:bg-red-100"
                            : "border-gray-300 text-gray-700 hover:bg-gray-50"
                        }`}
                      >
                        {removingStockSku === sku ? "Removing…" : "Remove"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table
                className="w-full border-collapse"
                style={{ borderSpacing: 0 }}
              >
                <thead>
                  <tr className="bg-gray-100">
                    <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-gray-800 border border-gray-300 text-center">
                      Product
                    </th>
                    <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-gray-800 border border-gray-300 text-center">
                      Quantity
                    </th>
                    <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-gray-800 border border-gray-300 text-center">
                      Total
                    </th>
                    <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-gray-800 border border-gray-300 text-center">
                      Delivery time
                    </th>
                    <th className="py-3 px-4 w-10 border border-gray-300 bg-gray-100" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => {
                    const item = row.itemId;
                    const name = item?.name ?? "Product";
                    const shortDesc = item?.shortDescription ?? "";
                    const color = row.variant?.color ?? "";
                    const colorHex = row.variant?.hex ?? "";
                    const size =
                      row.variant?.size ?? row.variant?.sizeLabel ?? "";
                    const imageUrl = row.variant?.imageUrl ?? "";
                    const sku = row.variant?.sku;
                    const qty = row.quantity ?? 1;
                    const unitPrice =
                      row.unitPrice ??
                      item?.discountedPrice ??
                      item?.price ??
                      0;
                    const itemTotal = row.itemTotal ?? unitPrice * qty;
                    const selectedDeliveryId =
                      row.selectedDeliveryId?.toString?.() ??
                      row.selectedDeliveryId;
                    const selectedOpt = deliveryOptions.find(
                      (d) =>
                        (d._id?.toString?.() ?? d._id) === selectedDeliveryId,
                    );
                    const deliveryLabel =
                      selectedOpt?.deliveryType === "90_MIN"
                        ? "90 MIN DELIVERY"
                        : selectedOpt?.deliveryType === "ONE_DAY"
                          ? "1 DAY DELIVERY"
                          : selectedOpt?.deliveryType || "Standard";
                    const productId = item?._id;
                    const productPath = productId
                      ? getProductPath(productId, name, shortDesc)
                      : null;
                    const isOutOfStock = isRowStockBlocked(row);

                    return (
                      <tr
                        key={row._id ?? sku}
                        className={`align-middle border-b ${
                          isOutOfStock
                            ? "border-red-300 bg-red-50/40"
                            : "border-gray-200"
                        }`}
                      >
                        <td className="pr-4 py-4">
                          <div className="flex gap-3">
                            <div className="w-[70px] h-[95px] shrink-0 overflow-hidden bg-gray-100 rounded-sm">
                              {productPath ? (
                                <Link
                                  to={productPath}
                                  className="block w-full h-full"
                                >
                                  {imageUrl ? (
                                    <img
                                      src={imageUrl}
                                      alt={name}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">
                                      No image
                                    </div>
                                  )}
                                </Link>
                              ) : imageUrl ? (
                                <img
                                  src={imageUrl}
                                  alt={name}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">
                                  No image
                                </div>
                              )}
                            </div>
                            <div className="min-w-0">
                              {isOutOfStock ? (
                                <p className="mb-1 inline-flex rounded bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-700">
                                  Out of stock
                                </p>
                              ) : null}
                              {productPath ? (
                                <Link
                                  to={productPath}
                                  className="block hover:underline"
                                >
                                  <p className="font-bold text-black uppercase tracking-wide text-sm">
                                    {name}
                                  </p>
                                  <CartItemDescription text={shortDesc} />
                                  {(color || size) && (
                                    <p className="text-gray-600 text-xs mt-1 normal-case flex items-center gap-1.5 flex-wrap">
                                      {color && (
                                        <span className="inline-flex items-center gap-1.5">
                                          <span
                                            className="w-4 h-4 rounded-full shrink-0 border border-gray-300"
                                            style={{
                                              backgroundColor:
                                                /^#([0-9A-Fa-f]{3}){1,2}$/.test(
                                                  colorHex,
                                                )
                                                  ? colorHex
                                                  : "#999",
                                            }}
                                            title={color}
                                            aria-hidden
                                          />
                                          <span>{color}</span>
                                        </span>
                                      )}
                                      {color && size && (
                                        <span className="text-gray-400">|</span>
                                      )}
                                      {size && <span>Size: {size}</span>}
                                    </p>
                                  )}
                                </Link>
                              ) : (
                                <>
                                  <p className="font-bold text-black uppercase tracking-wide text-sm">
                                    {name}
                                  </p>
                                  <CartItemDescription text={shortDesc} />
                                  {(color || size) && (
                                    <p className="text-gray-600 text-xs mt-1 normal-case flex items-center gap-1.5 flex-wrap">
                                      {color && (
                                        <span className="inline-flex items-center gap-1.5">
                                          <span
                                            className="w-4 h-4 rounded-full shrink-0 border border-gray-300"
                                            style={{
                                              backgroundColor:
                                                /^#([0-9A-Fa-f]{3}){1,2}$/.test(
                                                  colorHex,
                                                )
                                                  ? colorHex
                                                  : "#999",
                                            }}
                                            title={color}
                                            aria-hidden
                                          />
                                          <span>{color}</span>
                                        </span>
                                      )}
                                      {color && size && (
                                        <span className="text-gray-400">|</span>
                                      )}
                                      {size && <span>Size: {size}</span>}
                                    </p>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-4 text-center align-middle">
                          <div className="inline-flex items-center bg-gray-100 border border-gray-200 rounded-md overflow-hidden">
                            <span className="w-10 h-9 flex items-center justify-center border-x border-gray-200 text-sm bg-white">
                              {qty}
                            </span>
                          </div>
                        </td>
                        <td className="pl-4 py-4 text-right align-middle text-sm whitespace-nowrap">
                          Rs.{" "}
                          {Number(itemTotal).toLocaleString("en-IN", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </td>
                        <td className="pl-4 py-4 align-middle text-sm text-gray-700">
                          {deliveryLabel}
                        </td>
                        <td className="pl-2 py-4 align-middle">
                          <button
                            type="button"
                            onClick={() => handleRemoveCartRow(row)}
                            disabled={removingStockSku === sku}
                            className={`rounded-md border px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors disabled:opacity-50 ${
                              isOutOfStock
                                ? "border-red-500 bg-red-50 text-red-700 hover:bg-red-100"
                                : "border-gray-300 text-gray-700 hover:bg-gray-50"
                            }`}
                            aria-label={`Remove ${name} from cart`}
                          >
                            {removingStockSku === sku ? "…" : "Remove"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right column: Delivery, Coupon, Bill Summary (same as cart) */}
          <div className="lg:col-span-1 space-y-6 border border-gray-300 p-5 bg-white">
            {/* Delivery To */}
            <section>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-black mb-3">
                Delivery to:
              </h2>
              {addresses.length > 0 ? (
                <>
                  <select
                    value={
                      selectedAddress?._id != null
                        ? String(selectedAddress._id)
                        : addresses[0]?._id != null
                          ? String(addresses[0]._id)
                          : ""
                    }
                    onChange={(e) => {
                      const id = e.target.value;
                      const addr = addresses.find(
                        (a) => String(a._id ?? "") === id,
                      );
                      debugLog("[Checkout] address select changed", {
                        id,
                        addr: addr?._id,
                      });
                      if (addr) setSelectedAddress(addr);
                    }}
                    className="w-full border border-gray-300 py-2 px-3 text-sm mb-3 bg-white rounded-none"
                  >
                    {addresses.map((addr) => (
                      <option key={addr._id} value={String(addr._id ?? "")}>
                        {addr.name} – {addr.addressLine}
                      </option>
                    ))}
                  </select>
                  {/* Selected address details below dropdown — always visible when we have addresses */}
                  {(() => {
                    const selectedId =
                      selectedAddress?._id != null
                        ? String(selectedAddress._id)
                        : addresses[0]?._id != null
                          ? String(addresses[0]._id)
                          : null;
                    const toShow = selectedId
                      ? (addresses.find(
                          (a) => String(a._id ?? "") === selectedId,
                        ) ??
                        addresses.find((a) => a.isDefault) ??
                        addresses[0])
                      : (addresses.find((a) => a.isDefault) ?? addresses[0]);
                    if (!toShow) return null;
                    const contactPhone = formatIndianPhoneForDisplay(
                      toShow.phoneNumber,
                      toShow.countryCode,
                    );
                    return (
                      <div className="flex items-start justify-between gap-2 text-sm text-gray-800 mb-3 pt-1 border-t border-gray-200">
                        <div className="min-w-0">
                          <p className="font-semibold uppercase text-black">
                            {toShow.name}
                          </p>
                          <p className="text-gray-700 mt-1">
                            {formatAddress(toShow)}
                          </p>
                          {contactPhone && (
                            <p className="text-xs uppercase text-gray-600 mt-1">
                              Contact: {contactPhone}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => openEditAddressForm(toShow)}
                          className="shrink-0 mt-0.5 flex h-8 w-8 items-center justify-center text-gray-600 hover:text-black hover:bg-gray-100 transition-colors"
                          aria-label="Edit address"
                          title="Edit address"
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="h-4 w-4"
                            aria-hidden
                          >
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                          </svg>
                        </button>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <p className="text-sm text-gray-500 mb-3">
                  No address added. Add one to deliver.
                </p>
              )}
              <button
                type="button"
                onClick={openAddressForm}
                className="w-full border border-black py-2.5 px-4 text-sm font-medium uppercase bg-white text-black hover:bg-gray-50 transition-colors rounded-none"
              >
                Add new address
              </button>
            </section>

            {/* Add / Edit Address modal */}
            {addressFormOpen && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
                onClick={() => {
                  if (addressFormLoading) return;
                  setAddressFormOpen(false);
                  setEditingAddressId(null);
                }}
              >
                <div
                  className="bg-white w-full max-w-md max-h-[90vh] flex flex-col shadow-lg overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h3 className="text-sm font-semibold uppercase tracking-wider text-black">
                      {editingAddressId ? "Edit address" : "Add new address"}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        if (addressFormLoading) return;
                        setAddressFormOpen(false);
                        setEditingAddressId(null);
                      }}
                      className="p-2 text-gray-500 hover:text-black"
                      aria-label="Close"
                    >
                      ×
                    </button>
                  </div>
                  <form
                    onSubmit={handleAddressFormSubmit}
                    autoComplete="off"
                    className="overflow-y-auto p-4 flex-1 space-y-3"
                  >
                    {addressFormError && (
                      <div className="flex items-center gap-2.5 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-red-700 shadow-sm">
                        <svg className="h-4 w-4 shrink-0 text-red-600" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                        </svg>
                        <span>{addressFormError}</span>
                      </div>
                    )}
                    <div>
                      <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                        Name
                      </label>
                      <input
                        type="text"
                        value={addressForm.name}
                        onChange={(e) =>
                          handleAddressFormChange("name", e.target.value)
                        }
                        autoComplete="off"
                        className="w-full border border-gray-300 py-2 px-3 text-sm"
                        placeholder="Full name"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                        Phone Number
                      </label>
                      <div className="flex border border-gray-300 overflow-hidden rounded-none">
                        <span
                          className="shrink-0 flex items-center border-r border-gray-300 bg-gray-50 px-3 py-2 text-sm text-gray-600"
                          aria-hidden
                        >
                          {INDIA_PHONE_CODE}
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          value={addressForm.phoneNumber}
                          onChange={(e) =>
                            handleAddressFormChange(
                              "phoneNumber",
                              sanitizeAddressPhoneInput(e.target.value),
                            )
                          }
                          onBlur={() => {
                            const cleaned = sanitizeAddressPhoneInput(
                              addressForm.phoneNumber,
                            );
                            if (cleaned !== addressForm.phoneNumber) {
                              handleAddressFormChange("phoneNumber", cleaned);
                            }
                            setAddressFormPhoneError(
                              getAddressPhoneInputError(cleaned),
                            );
                          }}
                          className="min-w-0 flex-1 border-0 py-2 px-3 text-sm outline-none"
                          placeholder="10-digit mobile number"
                          required
                        />
                      </div>
                      {addressFormPhoneError && (
                        <p className="mt-1 text-xs text-red-600">
                          {addressFormPhoneError}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                        Address
                      </label>
                      <input
                        type="text"
                        value={addressForm.addressLine}
                        onChange={(e) =>
                          handleAddressFormChange("addressLine", e.target.value)
                        }
                        autoComplete="off"
                        className="w-full border border-gray-300 py-2 px-3 text-sm"
                        placeholder="Street, area, building"
                        required
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                          City
                        </label>
                        <input
                          type="text"
                          value={addressForm.city}
                          onChange={(e) =>
                            handleAddressFormChange("city", e.target.value)
                          }
                          autoComplete="off"
                          className="w-full border border-gray-300 py-2 px-3 text-sm"
                          placeholder="City"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                          State
                        </label>
                        <input
                          type="text"
                          value={addressForm.state}
                          onChange={(e) =>
                            handleAddressFormChange("state", e.target.value)
                          }
                          autoComplete="off"
                          className="w-full border border-gray-300 py-2 px-3 text-sm"
                          placeholder="State"
                          required
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                        Pincode
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={addressForm.pinCode}
                        onChange={(e) =>
                          handleAddressFormChange(
                            "pinCode",
                            e.target.value.replace(/\D/g, "").slice(0, 6)
                          )
                        }
                        onBlur={async () => {
                          const pin = String(addressForm.pinCode || "").trim().replace(/\D/g, "").slice(0, 6);
                          if (pin.length === 6) {
                            const check = await validatePincode(pin);
                            if (!check.valid) {
                              const msg = "Please enter a valid pincode";
                              setAddressFormPincodeError(msg);
                              window.alert(msg);
                            }
                          } else if (pin.length > 0 && pin.length < 6) {
                            setAddressFormPincodeError("Please enter a valid pincode");
                          }
                        }}
                        autoComplete="off"
                        className={`w-full border py-2 px-3 text-sm ${addressFormPincodeError ? 'border-red-500 text-red-600 font-semibold' : 'border-gray-300'}`}
                        placeholder="6-digit pincode"
                        required
                      />
                      {addressFormPincodeError && (
                        <div className="mt-1 flex items-center gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700">
                          <svg className="h-4 w-4 shrink-0 text-red-600" viewBox="0 0 20 20" fill="currentColor">
                            <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                          </svg>
                          <span>{addressFormPincodeError}</span>
                        </div>
                      )}
                      {addressFormPinLoading && !addressFormPincodeError && (
                        <p className="mt-1 text-xs text-gray-500">
                          Verifying pincode & fetching city/state…
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-medium uppercase text-gray-700 mb-1">
                        Type
                      </label>
                      <select
                        value={addressForm.addressType}
                        onChange={(e) =>
                          handleAddressFormChange("addressType", e.target.value)
                        }
                        className="w-full border border-gray-300 py-2 px-3 text-sm bg-white"
                        required
                      >
                        <option value="HOME">Home</option>
                        <option value="WORK">Work</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id="addr-default"
                        checked={!!addressForm.isDefault}
                        onChange={(e) =>
                          handleAddressFormChange("isDefault", e.target.checked)
                        }
                        className="rounded border-gray-300"
                      />
                      <label
                        htmlFor="addr-default"
                        className="text-sm text-gray-700"
                      >
                        Set as default address
                      </label>
                    </div>
                    <div className="flex gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (addressFormLoading) return;
                          setAddressFormOpen(false);
                          setEditingAddressId(null);
                        }}
                        className="flex-1 border border-gray-300 py-2 px-4 text-sm font-medium uppercase"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={addressFormLoading}
                        className="flex-1 bg-black text-white py-2 px-4 text-sm font-semibold uppercase hover:bg-gray-800 disabled:opacity-60"
                      >
                        {addressFormLoading ? "Saving…" : "Save address"}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Apply Coupon — same flow as Cart: applied bar with Remove, or input + Apply; modal with Apply/Remove per coupon, grey inapplicable */}
            <section>
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 className="text-sm font-semibold text-black">
                  Apply Coupon
                </h2>
                <button
                  type="button"
                  onClick={openCouponModal}
                  className="text-xs font-medium uppercase text-black hover:underline whitespace-nowrap"
                >
                  See all
                </button>
              </div>

              {/* You have X coupons alert banner */}
              {availableCoupons.length > 0 && !appliedCouponCode && (
                <div
                  onClick={openCouponModal}
                  className="mb-3 p-2.5 sm:p-3 bg-green-100 border border-green-400 rounded-md flex items-center justify-between cursor-pointer hover:border-amber-300 transition-all group"
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === "Enter" && openCouponModal()}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {/* <div className="w-7 h-7 rounded-full bg-amber-100 flex items-center justify-center shrink-0 text-amber-700">
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z"
                        />
                      </svg>
                    </div> */}
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-semibold text-gray-900 leading-tight">
                        You have {availableCoupons.length}{" "} 
                        {availableCoupons.length === 1 ? "offer" : "offers"}!
                      </p>
                      {/* <p className="text-[11px] sm:text-xs text-gray-600 leading-tight mt-0.5">
                        Use this to get more discount on your order.
                      </p> */}
                    </div>
                  </div>
                  <span className="text-[11px] sm:text-xs font-semibold text-green-800 uppercase tracking-wide group-hover:underline whitespace-nowrap ml-2">
                    View & Apply →
                  </span>
                </div>
              )}

              {appliedCouponCode ? (
                <div className="flex items-center justify-between gap-2 p-3 border border-green-600 bg-green-50/80">
                  <div className="min-w-0">
                    <span className="text-sm font-medium text-green-800 uppercase">
                      {appliedCouponCode}
                    </span>
                    {appliedCouponDisplayText && (
                      <p className="text-xs text-green-700 mt-0.5 normal-case">
                        {appliedCouponDisplayText}
                      </p>
                    )}
                    {couponGift && (
                      <p className="text-xs text-green-700 mt-0.5 normal-case">
                        {couponGift.note || "The gift item is delivered along with the item(s) you ordered."}
                      </p>
                    )}
                    {autoCouponReconciling && (
                      <p className="text-xs text-green-700 mt-0.5 normal-case">
                        Updating coupon...
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveCoupon}
                    className="text-xs font-semibold uppercase text-green-700 hover:text-green-900 underline"
                  >
                    Remove coupon
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2 items-stretch">
                    <div className="flex-1 min-w-[140px] relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none">
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                          aria-hidden
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z"
                          />
                        </svg>
                      </span>
                      <input
                        type="text"
                        placeholder="ENTER COUPON CODE HERE"
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value)}
                        className="w-full border border-gray-300 py-2 pl-9 pr-3 text-sm placeholder-gray-400 uppercase rounded-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleApplyCoupon}
                      className="bg-black text-white py-2 px-5 text-sm font-semibold uppercase hover:bg-gray-800 transition-colors whitespace-nowrap rounded-none"
                    >
                      Apply
                    </button>
                  </div>
                  {couponError && (
                    <p className="mt-1 text-xs text-red-600">{couponError}</p>
                  )}
                </>
              )}
            </section>

            {/* Coupons modal — larger, Apply/Remove per coupon, grey + disabled for inapplicable */}
            {couponModalOpen && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
                onClick={() => setCouponModalOpen(false)}
              >
                <div
                  className="bg-white w-full max-w-xl max-h-[85vh] flex flex-col shadow-xl rounded-sm overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 bg-gray-50">
                    <div>
                      <h3 className="text-base font-semibold uppercase tracking-wider text-black">
                        Available coupons
                      </h3>
                      {availableCoupons.length > 0 && (
                        <p className="text-xs text-gray-600 mt-0.5">
                          You have {availableCoupons.length}{" "}
                          {availableCoupons.length === 1 ? "coupon" : "coupons"}{" "}
                          available to get more discount
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setCouponModalOpen(false)}
                      className="p-2 text-gray-500 hover:text-black text-xl leading-none"
                      aria-label="Close"
                    >
                      ×
                    </button>
                  </div>
                  <div className="overflow-y-auto flex-1 p-5 scrollbar-hide">
                    {loadingCoupons ? (
                      <p className="text-sm text-gray-500 text-center py-10">
                        Loading coupons…
                      </p>
                    ) : availableCoupons.length === 0 ? (
                      <p className="text-sm text-gray-500 text-center py-10">
                        No coupons available.
                      </p>
                    ) : (
                      <ul className="space-y-4">
                        {availableCoupons.map((c) => {
                          const code = (c.code ?? "").trim();
                          const desc = c.description ?? "";
                          const rawType = (c.discountType || "").toUpperCase();
                          const type =
                            rawType === "PERCENT"
                              ? "PERCENT"
                              : rawType === "GIFT"
                                ? "GIFT"
                                : "FLAT";
                          const value = c.discountValue ?? 0;
                          const maxDiscount =
                            c.maxDiscountAmount ?? c.maxDiscount;
                          const minCart = c.minCartValue ?? 0;
                          const maxCart = c.maxCartValue;
                          const perUserLimit = c.perUserUsageLimit ?? 0;
                          const expiryDate = formatCouponDate(c.expiryDate);
                          const discountLabel =
                            type === "GIFT"
                              ? `Free gift${c.giftItemId?.name ? `: ${c.giftItemId.name}` : ""}`
                              : type === "PERCENT"
                                ? `${value}% off${maxDiscount ? ` (max Rs ${Number(maxDiscount).toLocaleString("en-IN")})` : ""}`
                                : `Rs ${Number(value).toLocaleString("en-IN")} off`;
                          const isApplied =
                            appliedCouponCode &&
                            String(appliedCouponCode).toUpperCase() ===
                              String(code).toUpperCase();
                          const applicable = isCouponApplicable(c, subTotal);
                          return (
                            <li
                              key={c._id ?? code}
                              className={
                                isApplied
                                  ? "ring-2 ring-green-600 ring-offset-1"
                                  : ""
                              }
                            >
                              <div
                                className={`w-full text-left border p-4 transition-colors ${applicable ? "border-gray-300 bg-white hover:border-gray-400" : "border-gray-200 bg-gray-100 cursor-not-allowed opacity-75"}`}
                              >
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="flex-1 min-w-0">
                                    <span
                                      className={`block font-semibold uppercase ${applicable ? "text-black" : "text-gray-500"}`}
                                    >
                                      {code}
                                    </span>
                                    {desc && (
                                      <span
                                        className={`block text-sm mt-1 ${applicable ? "text-gray-700" : "text-gray-500"}`}
                                      >
                                        {desc}
                                      </span>
                                    )}
                                    <span
                                      className={`block text-sm font-medium mt-1 ${applicable ? "text-gray-800" : "text-gray-500"}`}
                                    >
                                      {discountLabel}
                                    </span>
                                    <div className="mt-2 space-y-0.5 text-xs text-gray-500">
                                      {minCart > 0 && (
                                        <p>
                                          Min order: Rs{" "}
                                          {Number(minCart).toLocaleString(
                                            "en-IN",
                                          )}
                                        </p>
                                      )}
                                      {maxCart != null && maxCart > 0 && (
                                        <p>
                                          Valid on orders up to Rs{" "}
                                          {Number(maxCart).toLocaleString(
                                            "en-IN",
                                          )}
                                        </p>
                                      )}
                                      {expiryDate && (
                                        <p>Valid till: {expiryDate}</p>
                                      )}
                                      {perUserLimit > 0 && (
                                        <p>
                                          {perUserLimit === 1
                                            ? "One use per user"
                                            : `Use up to ${perUserLimit} times per user`}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                  <div className="shrink-0">
                                    {isApplied ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          handleRemoveCoupon();
                                          setCouponModalOpen(false);
                                        }}
                                        className="px-4 py-2 text-xs font-semibold uppercase border border-green-600 text-green-700 bg-white hover:bg-green-50 transition-colors"
                                      >
                                        Remove coupon
                                      </button>
                                    ) : applicable ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleApplyCouponFromModal(code)
                                        }
                                        className="px-4 py-2 text-xs font-semibold uppercase bg-black text-white hover:bg-gray-800 transition-colors"
                                      >
                                        Apply
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled
                                        className="px-4 py-2 text-xs font-semibold uppercase bg-gray-300 text-gray-500 cursor-not-allowed"
                                      >
                                        Not applicable
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}

            {couponGift ? (
              <div className="border border-green-600 bg-green-50/80 rounded-sm p-3.5 sm:p-4 flex items-start gap-3">
                {couponGift.image ? (
                  <img
                    src={couponGift.image}
                    alt=""
                    className="h-12 w-12 rounded object-cover shrink-0"
                  />
                ) : null}
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-green-800">
                    Free gift with your coupon: {couponGift.name}
                  </p>
                  <p className="text-xs text-green-700 mt-0.5">
                    {couponGift.note || "The gift item is delivered along with the item(s) you ordered."}
                  </p>
                </div>
              </div>
            ) : (
              <FreeGiftPicker
                selectedGift={selectedGift}
                onChange={setSelectedGift}
              />
            )}

            {/* Donation */}
            <DonationPicker
              className="border border-gray-200 rounded-sm bg-[#fafafa] p-3.5 sm:p-4"
              donationEnabled={donationEnabled}
              donationAmount={donationAmount}
              donationPresetUsed={donationPresetUsed}
              donationError={donationError}
              onSelectPreset={handleDonationPresetSelect}
            />

            {/* Bill Summary */}
            <section>
              <h2 className="text-sm font-semibold text-black mb-3">
                Bill Summary
              </h2>
              <BindOfferProgressBanner bindOffers={bindOffers} className="mb-3" />
              {!hasSummaryFromApi && loading ? (
                <p className="text-sm text-gray-500">Loading summary…</p>
              ) : (
                <div className="space-y-2.5 text-sm">
                  <BillSummaryItemTotal
                    summary={summary}
                    bindOffers={bindOffers}
                    subTotalAfterDiscount={subTotalAfterDiscount}
                  />
                  {chargesList.map((c) => (
                    <div
                      key={c.key || c.description}
                      className="flex justify-between items-center"
                    >
                      <span className="text-gray-700">
                        {c.description || c.key || "Platform Fee"}
                      </span>
                      <span className="font-medium">
                        {c.amount != null && c.amount > 0 ? (
                          <>
                            Rs{" "}
                            {Number(c.amount).toLocaleString("en-IN", {
                              maximumFractionDigits: 0,
                            })}
                          </>
                        ) : (
                          <span className="text-green-700 font-medium">
                            Free
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                  <BindOfferBillRows bindOffers={bindOffers} formatRsFn={formatRsDiscount} />
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Coupon</span>
                    <span className="font-medium">
                      {autoCouponReconciling ? (
                        <span className="text-gray-500">Updating...</span>
                      ) : coupon?.discountAmount > 0 ? (
                        <>−{formatRs(coupon.discountAmount)}</>
                      ) : (
                        <span className="text-gray-500 font-normal">—</span>
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Delivery</span>
                    <span className="font-medium">
                      {deliverySummary?.totalCharge != null &&
                      deliverySummary.totalCharge > 0 ? (
                        formatRs(deliverySummary.totalCharge)
                      ) : (
                        <span className="text-green-700 font-medium">Free</span>
                      )}
                    </span>
                  </div>
                  {walletUsedFromSummary > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Wallet used</span>
                      <span className="font-medium text-green-700">
                        −{formatRs(walletUsedFromSummary)}
                      </span>
                    </div>
                  )}
                  {rewardPointsToEarn > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">
                        Reward points earned
                      </span>
                      <span className="font-medium text-green-700">
                        +{Number(rewardPointsToEarn).toLocaleString("en-IN")}{" "}
                        pts
                      </span>
                    </div>
                  )}
                  {taxableAmount > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Taxable amount</span>
                      <span className="font-medium">
                        {formatRs(taxableAmount)}
                      </span>
                    </div>
                  )}
                  {totalGst > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Total GST</span>
                      <span className="font-medium">{formatRs(totalGst)}</span>
                    </div>
                  )}
                  {donationLineAmount > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Donation</span>
                      <span className="font-medium">
                        {formatRs(donationLineAmount)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between items-center pt-3 mt-2 border-t border-gray-300">
                    <span className="font-bold text-black">Total</span>
                    <span className="font-bold text-base">
                      {coupon?.discountAmount > 0 &&
                        finalPayable < (summary.subTotal ?? 0) && (
                          <span className="text-gray-400 line-through mr-1 text-sm">
                            Rs{" "}
                            {Number(summary.subTotal).toLocaleString("en-IN", {
                              maximumFractionDigits: 0,
                            })}
                          </span>
                        )}
                      Rs{" "}
                      {Number(finalPayable).toLocaleString("en-IN", {
                        maximumFractionDigits: 0,
                      })}
                    </span>
                  </div>
                </div>
              )}
            </section>

            {/* Payment method */}
            <section>
              <h2 className="text-[12px] sm:text-[13px] font-semibold uppercase tracking-widest text-black mb-2.5 sm:mb-3">
                Choose delivery mode
              </h2>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    if (paymentMode === "COD") return;
                    if (hasCodCharges) {
                      setCodWarningOpen(true);
                    } else {
                      debugLog(
                        "[Checkout][Payment] COD selected directly (no COD charges)",
                      );
                      setUseWalletForOnline(false);
                      setPaymentMode("COD");
                    }
                  }}
                  className="w-full flex items-center justify-between bg-[#f2f2f2] px-3.5 sm:px-4 py-2.5 sm:py-3 text-left"
                >
                  <span className="text-[12px] sm:text-[13px] uppercase tracking-[0.04em] text-[#5f5f5f]">
                    Cash on Delivery
                  </span>
                  <span
                    className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border text-[9px] leading-none ${paymentMode === "COD" ? "border-black bg-black text-white" : "border-black text-transparent"}`}
                  >
                    ✓
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    debugLog("[Checkout] paymentMode changed to RAZORPAY");
                    setPaymentMode("RAZORPAY");
                    setUseWalletForOnline(false);
                  }}
                  className="w-full flex items-center justify-between bg-[#f2f2f2] px-3.5 sm:px-4 py-2.5 sm:py-3 text-left"
                >
                  <span className="text-[12px] sm:text-[13px] uppercase tracking-[0.04em] text-[#5f5f5f]">
                    Online Payment
                  </span>
                  <span
                    className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border text-[9px] leading-none ${paymentMode === "RAZORPAY" ? "border-black bg-black text-white" : "border-black text-transparent"}`}
                  >
                    ✓
                  </span>
                </button>

                {/* Pay later (Nimble) — disabled
                <button
                  type="button"
                  onClick={() => {
                    debugLog('[Checkout] paymentMode changed to NIMBLE')
                    setPaymentMode(PAYMENT_MODES.NIMBLE)
                    setUseWalletForOnline(false)
                  }}
                  className="w-full flex items-center justify-between bg-[#f2f2f2] px-3.5 sm:px-4 py-2.5 sm:py-3 text-left"
                >
                  <span className="text-[12px] sm:text-[13px] uppercase tracking-[0.04em] text-[#5f5f5f]">Buy now, pay later</span>
                  <span className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border text-[9px] leading-none ${paymentMode === 'NIMBLE' ? 'border-black bg-black text-white' : 'border-black text-transparent'}`}>
                    ✓
                  </span>
                </button>
                {paymentMode === PAYMENT_MODES.NIMBLE && (
                  <p className="px-3.5 sm:px-4 pb-2.5 text-[11px] leading-snug text-[#666] bg-[#f2f2f2]">
                    Opens Nimbbl checkout — select <strong>Pay Later</strong> (LazyPay, Simpl, etc.) if shown.
                  </p>
                )}
                */}

                <button
                  type="button"
                  onClick={() => {
                    if (!walletApplicable) {
                      setPaymentMode(PAYMENT_MODES.RAZORPAY);
                      setUseWalletForOnline(true);
                      return;
                    }
                    setUseWalletForOnline((prev) => !prev);
                  }}
                  className={`w-full flex items-center justify-between bg-[#f2f2f2] px-3.5 sm:px-4 py-2.5 sm:py-3 text-left transition-opacity ${
                    walletApplicable ? "opacity-100" : "opacity-50"
                  }`}
                >
                  <span className="text-[12px] sm:text-[13px] uppercase tracking-[0.04em] text-[#5f5f5f]">
                    Use Wallet
                    <span className="ml-1.5 text-[10px] sm:text-[11px] normal-case tracking-normal text-[#666666]">
                      {walletBalanceLoading
                        ? "(Loading...)"
                        : `(${formatRs(walletBalance)})`}
                    </span>
                  </span>
                  <span
                    className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border text-[9px] leading-none ${
                      walletApplicable && useWalletForOnline
                        ? "border-black bg-black text-white"
                        : "border-black text-transparent"
                    }`}
                  >
                    ✓
                  </span>
                </button>
              </div>
            </section>

            {/* COD warning popup */}
            {codWarningOpen && (
              <div
                className="fixed inset-0 z-120 flex items-center justify-center p-4 bg-gray-900/60"
                onClick={() => setCodWarningOpen(false)}
                role="dialog"
                aria-modal="true"
              >
                <div
                  className="w-full max-w-md bg-white rounded-lg shadow-2xl overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="px-5 py-4 border-b border-gray-200 bg-gray-50">
                    <h3 className="text-sm font-semibold uppercase tracking-wider text-black">
                      Cash on delivery charges
                    </h3>
                  </div>
                  <div className="px-5 py-4 text-sm text-gray-700">
                    {applicableCodCharge > 0 ? (
                      <>
                        If you choose Cash on Delivery (COD), an extra charge of{" "}
                        <strong>{formatRs(applicableCodCharge)}</strong> will apply.
                        <span className="block mt-1 text-gray-500 text-xs">
                          Choose online payment for the best price.
                        </span>
                      </>
                    ) : (
                      "If you choose COD, extra COD charges may apply. Choose online payment for lower price."
                    )}
                  </div>
                  <div className="px-5 py-4 border-t border-gray-200 flex gap-2 justify-end">
                    <button
                      type="button"
                      onClick={() => setCodWarningOpen(false)}
                      className="px-4 py-2 text-sm font-semibold uppercase border border-gray-300 text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        debugLog(
                          "[Checkout][Payment] COD selected from warning modal",
                          {
                            appliedCouponCode,
                            autoIncludedCouponCode,
                          },
                        );
                        setCodWarningOpen(false);
                        setUseWalletForOnline(false);
                        setPaymentMode("COD");
                      }}
                      className="px-4 py-2 text-sm font-semibold uppercase border border-black bg-black text-white hover:bg-gray-800 transition-colors"
                    >
                      Choose COD
                    </button>
                  </div>
                </div>
              </div>
            )}

            {addressConfirmOpen && selectedAddress && deliveryAddressCheck.valid && (
              <div
                className="fixed inset-0 z-120 flex items-center justify-center p-4 bg-gray-900/60"
                onClick={() =>
                  !placeOrderLoading && setAddressConfirmOpen(false)
                }
                role="dialog"
                aria-modal="true"
                aria-labelledby="address-confirm-title"
              >
                <div
                  className="w-full max-w-md bg-white shadow-2xl overflow-hidden"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200 bg-gray-50">
                    <div className="min-w-0">
                      <h3
                        id="address-confirm-title"
                        className="text-sm font-semibold uppercase tracking-wider text-black"
                      >
                        Confirm delivery address
                      </h3>
                      <p className="mt-1 text-xs text-gray-600">
                        Please verify your address and mobile number before
                        placing the order.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAddressConfirmOpen(false)}
                      disabled={placeOrderLoading}
                      className="shrink-0 flex h-8 w-8 items-center justify-center text-xl leading-none text-gray-600 hover:bg-gray-200 hover:text-black transition-colors disabled:opacity-60"
                      aria-label="Close"
                    >
                      ×
                    </button>
                  </div>
                  <div className="px-5 py-4 text-sm text-gray-800 space-y-3">
                    {deliveryAddressCheck.phoneCorrectionNote && (
                      <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2">
                        {deliveryAddressCheck.phoneCorrectionNote}
                      </p>
                    )}
                    <div>
                      <p className="text-xs font-semibold uppercase text-gray-500">
                        Deliver to
                      </p>
                      <p className="mt-1 font-semibold text-black uppercase">
                        {selectedAddress.name}
                      </p>
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold uppercase text-gray-500">
                          Address
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setAddressConfirmOpen(false);
                            openEditAddressForm(selectedAddress);
                          }}
                          disabled={placeOrderLoading}
                          className="flex h-7 w-7 items-center justify-center text-gray-600 hover:text-black hover:bg-gray-100 transition-colors disabled:opacity-60"
                          aria-label="Edit address"
                          title="Edit address"
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="h-4 w-4"
                            aria-hidden
                          >
                            <path d="M12 20h9" />
                            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                          </svg>
                        </button>
                      </div>
                      <p className="mt-1 text-gray-700">
                        {formatAddress(selectedAddress)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-semibold uppercase text-gray-500">
                        Mobile number
                      </p>
                      <p className="mt-1 text-base font-semibold text-black tracking-wide">
                        {deliveryAddressCheck.displayPhone}
                      </p>
                    </div>
                    {selectedAddress.addressType && (
                      <p className="text-xs uppercase text-gray-500">
                        {selectedAddress.addressType}
                      </p>
                    )}
                  </div>
                  <div className="px-5 py-4 border-t border-gray-200 flex flex-col sm:flex-row gap-2 sm:justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setAddressConfirmOpen(false);
                        navigate(ROUTES.ADDRESS);
                      }}
                      disabled={placeOrderLoading}
                      className="px-4 py-2.5 text-sm font-semibold uppercase border border-gray-300 text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-60"
                    >
                      Change address
                    </button>
                    <button
                      type="button"
                      onClick={handlePlaceOrder}
                      disabled={placeOrderLoading}
                      className="px-4 py-2.5 text-sm font-semibold uppercase border border-black bg-black text-white hover:bg-gray-800 transition-colors disabled:opacity-60"
                    >
                      {placeOrderLoading ? "Placing order…" : "Confirm & place order"}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="pt-4 border-t border-gray-200">
              {lastVerifyError && (
                <div className="mb-4 p-3 border border-amber-200 bg-amber-50 rounded">
                  <p className="text-sm text-amber-800">{lastVerifyError}</p>
                  {lastVerifyPayload && (
                    <button
                      type="button"
                      onClick={async () => {
                        debugLog("[Checkout] Retry verification clicked", {
                          lastVerifyPayload: lastVerifyPayload
                            ? {
                                razorpay_order_id:
                                  lastVerifyPayload.razorpay_order_id,
                              }
                            : null,
                        });
                        setLastVerifyError(null);
                        setPlaceOrderLoading(true);
                        try {
                          const verifyRes =
                            await paymentService.verifyPayment(
                              lastVerifyPayload,
                            );
                          const data = verifyRes?.data?.data ?? verifyRes?.data;
                          const orderId = data?.orderId ?? data?.order?.orderId;
                          paymentSuccessHandledRef.current = true;
                          refetchCart();
                          debugLog(
                            "[Checkout] Retry verification success, navigate:",
                            orderId,
                          );
                          navigateToThankYou(navigate, {
                            orderId,
                            paymentMode: PAYMENT_MODES.RAZORPAY,
                            value: getServerOrderValue(data?.order ?? data),
                            items,
                          });
                        } catch (err) {
                          debugLog(
                            "[Checkout] Retry verification error:",
                            err?.response?.data ?? err?.message,
                          );
                          setLastVerifyError(
                            err?.response?.data?.message ??
                              err?.message ??
                              "Payment verification failed.",
                          );
                        } finally {
                          setPlaceOrderLoading(false);
                        }
                      }}
                      disabled={placeOrderLoading}
                      className="mt-2 text-sm font-semibold uppercase text-black border border-black py-2 px-4 hover:bg-gray-100 disabled:opacity-60"
                    >
                      Retry verification
                    </button>
                  )}
                </div>
              )}
              {hasOutOfStockItem && (
                <div className="mb-3 rounded-md border border-red-200 bg-red-50 p-3">
                  <p className="text-sm font-semibold text-red-700">
                    {outOfStockRows.length === 1
                      ? "1 item is out of stock"
                      : `${outOfStockRows.length} items are out of stock`}
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-red-700">
                    {outOfStockRows.map((row) => (
                      <li key={cartRowStockKey(row) || row._id}>
                        <span className="font-medium">{cartRowDisplayName(row)}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveCartRow(row)}
                          disabled={
                            removingStockSku ===
                            (row?.variant?.sku ?? row?.sku)
                          }
                          className="ml-2 underline disabled:opacity-50"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-red-600">
                    Remove the listed item(s) to place your order.
                  </p>
                </div>
              )}
              {addresses.length === 0 && (
                <p className="text-sm text-red-600 font-medium mb-2">
                  Add a delivery address to place your order.
                </p>
              )}
              {!deliveryAddressCheck.valid && selectedAddress?._id && (
                <p className="text-sm text-red-600 font-medium mb-2">
                  {deliveryAddressCheck.error}
                </p>
              )}
              <button
                type="button"
                onClick={handlePlaceOrderClick}
                disabled={
                  placeOrderLoading ||
                  checkingPaymentStatus ||
                  !deliveryAddressCheck.valid ||
                  hasOutOfStockItem
                }
                className="block w-full bg-black text-white py-3 px-4 text-center font-semibold uppercase hover:bg-gray-800 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {placeOrderLoading
                  ? paymentMode === "COD"
                    ? "Placing order…"
                    : "Opening payment…"
                  : checkingPaymentStatus
                    ? "Checking payment…"
                    : hasOutOfStockItem
                      ? "Remove out of stock items to continue"
                      : "Place order"}
              </button>
              <Link
                to={ROUTES.CART}
                className="mt-3 block w-full text-center text-sm font-medium uppercase text-black hover:underline"
              >
                Back to cart
              </Link>
              <Link
                to={ROUTES.SEARCH}
                className="mt-2 block w-full text-center text-sm text-gray-600 hover:underline"
              >
                Continue shopping
              </Link>
              <Link
                to={ROUTES.WISHLIST}
                className="mt-2 block w-full text-center text-sm text-gray-600 hover:underline"
              >
                View wishlist
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default CheckoutPage;
