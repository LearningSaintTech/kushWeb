import { useState, useEffect, useRef } from "react";
import { debugLog } from '../../utils/debugLog.js';
import { useSelector } from "react-redux";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../../app/context/AuthContext";
import { useSupportChat } from "../../app/context/SupportChatContext";
import { orderService } from "../../services/order.service.js";
import { itemsService } from "../../services/items.service.js";
import { cancellationService } from "../../services/cancellation.service.js";
import { exchangeService } from "../../services/exchange.service.js";
import { returnService } from "../../services/return.service.js";
import { policyService } from "../../services/policy.service.js";
import { ROUTES, getOrderTrackPath } from "../../utils/constants";
import SafeExternalLink from "../../shared/components/SafeExternalLink.jsx";
import ShipmentTrackingCard, {
  OrderStatusBanner,
} from "../../shared/components/ShipmentTrackingCard.jsx";
import {
  formatCarrierStatus,
  findReturnStepHistory,
  formatReturnCarrierStatus,
  formatStatusHistoryEntryLabel,
  buildStatusHistoryTimeline,
  getCurrentReturnStepIndex,
  getExchangeDocStatusLabel,
  getKhushStatusLabel,
  getProviderLabel,
  getReturnDisplayStatus,
  getReturnDocStatusLabel,
  getReturnStepCompletion,
  getTrackButtonLabel,
  hasThirdPartyCarrierManifest,
  looksLikeShadowfaxAwb,
  mapCarrierTrackingSnapshot as mapSharedCarrierSnapshot,
  normalizeApiCarrierTracking,
  resolveTrackPagePrimaryStatus,
  resolveTrackingUrl as resolveCarrierTrackingUrl,
  RETURN_ITEM_STATUSES,
  RETURN_STEPPER,
  formatCarrierScanLabel,
} from "../../utils/orderTracking.js";
import {
  formatPaymentLine,
  isCodPayment,
  resolvePaymentMode,
} from "../../utils/paymentMode";
import { navigateToOrderCancelled } from "../checkout/orderConversion.js";
import { reviewsService } from "../../services/reviews.service.js";
import { trackEvent } from "../../analytics";
import { getOfferBadgeText } from "../../utils/bindOffer.js";
import OrderGiftNote from "./OrderGiftNote";
import {
  BindOfferBillRows,
  BindOfferLineNote,
} from "../../shared/components/BindOfferCartExtras.jsx";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Download,
  Star,
  X,
  ImagePlus,
  Plus,
} from "lucide-react";

const QUANTITY_LABELS = {
  1: "One",
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
  9: "Nine",
  10: "Ten",
};
function getExchangeQuantityOptions(maxQuantity) {
  const max = Math.max(1, Math.min(Number(maxQuantity) || 1, 10));
  return Array.from({ length: max }, (_, i) => {
    const value = i + 1;
    return { value, label: QUANTITY_LABELS[value] || String(value) };
  });
}

const FALLBACK_CANCEL_REASONS = [
  "Changed my mind",
  "Wrong size or color",
  "Ordered by mistake",
  "Found a better price elsewhere",
  "Delivery too late",
  "Other",
];

const EXCHANGE_IMAGE_MIN = 3;
const EXCHANGE_IMAGE_MAX = 3;

const FALLBACK_EXCHANGE_REASONS = [
  "Wrong size",
  "Wrong color",
  "Defective or damaged",
  "Not as described",
  "Changed my mind",
  "Other",
];

const FALLBACK_RETURN_REASONS = [
  { key: "SIZE", label: "Size-related issues", requiresUnboxingVideo: false },
  { key: "COLOR", label: "Color-related issues", requiresUnboxingVideo: false },
  {
    key: "MANUFACTURING_DEFECT",
    label: "Manufacturing defects",
    requiresUnboxingVideo: true,
  },
  {
    key: "WRONG_PRODUCT",
    label: "Wrong product delivered",
    requiresUnboxingVideo: false,
  },
  { key: "LATE_DELIVERY", label: "Late delivery", requiresUnboxingVideo: false },
  { key: "CHANGED_MIND", label: "Changed of mind", requiresUnboxingVideo: false },
  { key: "DESIGN_MISMATCH", label: "Design mismatch", requiresUnboxingVideo: false },
  { key: "PACKAGING_ISSUE", label: "Packaging issues", requiresUnboxingVideo: false },
  { key: "DAMAGE", label: "Damage", requiresUnboxingVideo: true },
];


// Delivery lifecycle from ORDER_STATUS_ENUM (order.model.js) - used for progress bar
const DELIVERY_STATUS_ORDER = [
  "CREATED",
  "CONFIRMED",
  "PROCESSING",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

/** Only show "Cancel order" before shipment / courier pickup (backend may still send isCancellable). */
const CANCEL_ORDER_UI_STATUSES = new Set([
  "CREATED",
  "CONFIRMED",
  "PROCESSING",
]);

const STEPPER = [
  { key: "order_placed", label: "Order Placed", statuses: ["CREATED"] },
  { key: "confirmed", label: "Confirmed", statuses: ["CONFIRMED"] },
  { key: "processing", label: "Processing", statuses: ["PROCESSING"] },
  { key: "shipped", label: "Shipped", statuses: ["SHIPPED"] },
  {
    key: "out_for_delivery",
    label: "Out for Delivery",
    statuses: ["OUT_FOR_DELIVERY"],
  },
  { key: "delivered", label: "Delivered", statuses: ["DELIVERED"] },
];

const EXCHANGE_STATUSES = [
  "EXCHANGE_REQUESTED",
  "EXCHANGE_APPROVED",
  "EXCHANGE_REJECTED",
  "EXCHANGE_PICKUP_SCHEDULED",
  "EXCHANGE_OUT_FOR_PICKUP",
  "EXCHANGE_PICKED",
  "EXCHANGE_RECEIVED",
  "EXCHANGE_PROCESSING",
  "EXCHANGE_SHIPPED",
  "EXCHANGE_OUT_FOR_DELIVERY",
  "EXCHANGE_DELIVERED",
  "EXCHANGE_COMPLETED",
];

// Exchange stepper (EXCHANGE_COMPLETED shown as final step "Exchange Delivered")
const EXCHANGE_STEPPER = [
  {
    key: "EXCHANGE_REQUESTED",
    label: "Exchange Requested",
    statuses: ["EXCHANGE_REQUESTED"],
  },
  {
    key: "EXCHANGE_APPROVED",
    label: "Exchange Approved",
    statuses: ["EXCHANGE_APPROVED"],
  },
  {
    key: "EXCHANGE_PICKUP_SCHEDULED",
    label: "Exchange Pickup Scheduled",
    statuses: ["EXCHANGE_PICKUP_SCHEDULED"],
  },
  {
    key: "EXCHANGE_OUT_FOR_PICKUP",
    label: "Exchange Out for Pickup",
    statuses: ["EXCHANGE_OUT_FOR_PICKUP"],
  },
  {
    key: "EXCHANGE_PICKED",
    label: "Exchange Picked",
    statuses: ["EXCHANGE_PICKED"],
  },
  {
    key: "EXCHANGE_RECEIVED",
    label: "Exchange Received",
    statuses: ["EXCHANGE_RECEIVED"],
  },
  {
    key: "EXCHANGE_PROCESSING",
    label: "Exchange Processing",
    statuses: ["EXCHANGE_PROCESSING"],
  },
  {
    key: "EXCHANGE_SHIPPED",
    label: "Exchange Shipped",
    statuses: ["EXCHANGE_SHIPPED"],
  },
  {
    key: "EXCHANGE_OUT_FOR_DELIVERY",
    label: "Exchange Out for Delivery",
    statuses: ["EXCHANGE_OUT_FOR_DELIVERY"],
  },
  {
    key: "EXCHANGE_DELIVERED",
    label: "Exchange Delivered",
    statuses: ["EXCHANGE_DELIVERED", "EXCHANGE_COMPLETED"],
  },
];

const IN_PROGRESS_EXCHANGE_STATUSES = [
  "exchangeRequested",
  "exchangeApproved",
  "pickupScheduled",
  "pickedUp",
  "inTransit",
  "receivedAtWarehouse",
  "qualityCheck",
  "exchangeShipped",
  "outForDelivery",
  "exchangeDelivered",
];

function isNormalDeliveryType(v) {
  return String(v || "").toUpperCase() === "NORMAL";
}

function getReturnPickupTracking(returnDoc) {
  if (!returnDoc) return null;
  const provider = String(
    returnDoc.returnPickupProvider ||
      returnDoc.originalShippingProvider ||
      "",
  ).toUpperCase();
  const blitzPickup = returnDoc?.blitzshipz?.returnPickup;
  const blitzId = blitzPickup?.awb || blitzPickup?.reverseOrderId || null;
  const awb =
    blitzId ||
    returnDoc?.shadowfax?.returnPickup?.awb ||
    returnDoc?.delhivery?.returnPickup?.waybill ||
    returnDoc?.returnPickup?.manualTrackingId ||
    null;
  if (!awb) return null;
  // A number staff typed for a BlitzShipz order belongs to another courier, so it gets no link.
  const linkProvider = blitzId
    ? "BLITZSHIPZ"
    : ["SHADOWFAX", "DELHIVERY"].includes(provider)
      ? provider
      : provider === "BLITZSHIPZ"
        ? null
        : "SHIPROCKET";
  const trackingUrl = resolveTrackingUrl(
    returnDoc?.shadowfax?.returnPickup?.trackingUrl ||
      returnDoc?.delhivery?.returnPickup?.trackingUrl ||
      blitzPickup?.trackingUrl ||
      null,
    awb,
    linkProvider,
  );
  return { trackingNumber: awb, trackingUrl, provider: linkProvider };
}

function getReturnReasonOptions(returnPolicy) {
  const fromPolicy = (returnPolicy?.returnReasons || []).filter(
    (r) => r?.key && r?.label,
  );
  return fromPolicy.length ? fromPolicy : FALLBACK_RETURN_REASONS;
}

function isReturnInProgressStatus(statusUpper) {
  return RETURN_ITEM_STATUSES.has(statusUpper);
}

function isExchangeReplacementOrder(data) {
  if ((data?.orderType || "STANDARD") === "EXCHANGE") return true;
  if (data?.exchangeMeta?.originalOrderId) return true;
  const lineStatus = String(data?.status || "").toUpperCase();
  const linePayable = Number(
    data?.item?.finalPayable ?? data?.item?.itemSubtotal ?? NaN,
  );
  if (
    data?.item?.exchangeId &&
    linePayable === 0 &&
    !lineStatus.startsWith("EXCHANGE_")
  ) {
    return true;
  }
  return false;
}

function ReplacementOrderPriceMark({ compact = false }) {
  return (
    <div
      className={`inline-flex flex-col ${compact ? "gap-0.5" : "gap-1"} mt-2`}
    >
      <span className="inline-block w-fit rounded border border-gray-900 bg-gray-100 px-2 py-0.5 text-[10px] sm:text-xs font-bold uppercase tracking-wide text-gray-900">
        Replacement order
      </span>
      <span className="text-xs text-gray-500 uppercase">No charge</span>
    </div>
  );
}

const INTEGRATOR_COURIER_LABELS = new Set([
  "delhivery",
  "shiprocket",
]);

function displayCourierName(name) {
  const label = String(name || "").trim();
  if (!label) return null;
  if (INTEGRATOR_COURIER_LABELS.has(label.toLowerCase())) return null;
  return label;
}

function resolveTrackingUrl(url, trackingNumber, provider) {
  return resolveCarrierTrackingUrl(url, trackingNumber, provider);
}

function isSelfShippingDelivery(data) {
  const item = data?.item || {};
  const shipment = data?.shipment || {};
  if (hasThirdPartyCarrierManifest(item, shipment)) return false;
  const provider = String(
    item.shippingProvider || shipment.shippingProvider || "",
  ).toUpperCase();
  if (provider === "SELF_SHIPPING") return true;
  const courier = String(item.courier || shipment.courier || "").toLowerCase();
  return courier.includes("self shipping") || courier.includes("self-shipping");
}

function getSelfShippingDetails(data) {
  const item = data?.item || {};
  const shipment = data?.shipment || {};
  return item.selfShipping || shipment.selfShipping || {};
}

function isExternalSelfShipping(data) {
  const selfShip = getSelfShippingDetails(data);
  const mode = String(selfShip.mode || "").toUpperCase();
  if (mode === "EXTERNAL") return true;
  if (mode === "INTERNAL") return false;
  return Boolean(
    String(selfShip.carrierName || "").trim() ||
      String(selfShip.trackingUrl || "").trim(),
  );
}

function mapCarrierTrackingSnapshot(snapshot, data = null) {
  const base = mapSharedCarrierSnapshot(snapshot);
  if (!base && (!snapshot || !snapshot.selfShipping)) return null;
  if (!snapshot?.selfShipping || !data) {
    return base;
  }

  let courier = base?.courier || null;
  let resolvedTrackingUrl = base?.trackingUrl || null;
  let trackingNumber = base?.trackingNumber || null;
  const selfShip = getSelfShippingDetails(data);

  if (!courier) {
    courier =
      displayCourierName(
        selfShip.carrierName ||
          data?.item?.courier ||
          data?.shipment?.courier,
      ) ||
      (selfShip.carrierName ? String(selfShip.carrierName).trim() : null);
  }
  if (!resolvedTrackingUrl && typeof selfShip.trackingUrl === "string") {
    resolvedTrackingUrl = selfShip.trackingUrl.trim() || null;
  }
  if (!trackingNumber && data?.item?.trackingId) {
    trackingNumber = String(data.item.trackingId).trim();
  }

  let selfShippingMode = null;
  if (isExternalSelfShipping(data)) {
    selfShippingMode = "EXTERNAL";
  } else if (resolvedTrackingUrl || courier) {
    selfShippingMode = "EXTERNAL";
  } else {
    selfShippingMode = "INTERNAL";
  }

  return {
    trackingNumber,
    trackingUrl: resolvedTrackingUrl,
    status: base?.status || formatCarrierStatus(data?.status || data?.item?.status),
    courier,
    selfShipping: true,
    selfShippingMode,
    provider: snapshot.provider || "SELF_SHIPPING",
    leg: snapshot.leg || null,
  };
}

/** Prefer API carrierTracking (webhook-sourced), then derive from item fields. */
function getShipmentTrackingFromOrderItem(data) {
  const fromApi =
    normalizeApiCarrierTracking(data?.carrierTracking) ||
    normalizeApiCarrierTracking(data?.carrierTrackingLegs?.forward) ||
    mapCarrierTrackingSnapshot(data?.carrierTracking, data) ||
    mapCarrierTrackingSnapshot(data?.shipment?.carrierTracking, data);
  if (fromApi && !fromApi.selfShipping) return fromApi;
  return getCourierTrackingFromOrderItem(data);
}

/** Unified shipment tracking for NORMAL delivery (Shiprocket, Delhivery, Shadowfax, self shipping). */
function getCourierTrackingFromOrderItem(data) {
  const item = data?.item || {};
  const shipment = data?.shipment || {};
  const provider = String(
    item.shippingProvider || shipment.shippingProvider || "",
  ).toUpperCase();
  const itemStatus = String(data?.status || item.status || "").toUpperCase();

  const dl = item.delhivery || shipment.delhivery || {};
  const sr = item.shiprocket || shipment.shiprocket || data?.shiprocket || {};
  const sfx = item.shadowfax || shipment.shadowfax || {};
  const shadowfaxTrackingId =
    sfx.awb || item.trackingId || data?.trackingId || shipment.trackingId || null;

  if (provider === "DELHIVERY" || dl?.waybill) {
    const trackingNumber =
      dl.waybill ||
      item.trackingId ||
      data?.trackingId ||
      shipment.trackingId ||
      null;
    const trackingUrl = resolveTrackingUrl(
      dl.trackingUrl,
      trackingNumber,
      "DELHIVERY",
    );
    const hasAny = Boolean(
      trackingNumber ||
      trackingUrl ||
      (dl?.status && String(dl.status).trim()),
    );
    if (!hasAny) return null;
    return {
      trackingNumber,
      trackingUrl,
      status: formatCarrierStatus(dl.status) || dl.status || null,
      courier: displayCourierName(item.courier),
      provider: "DELHIVERY",
    };
  }

  if (
    provider === "SHADOWFAX" ||
    sfx?.awb ||
    looksLikeShadowfaxAwb(shadowfaxTrackingId)
  ) {
    const trackingNumber = shadowfaxTrackingId;
    const trackingUrl = resolveTrackingUrl(
      sfx.trackingUrl,
      trackingNumber,
      "SHADOWFAX",
    );
    const hasAny = Boolean(
      trackingNumber ||
      trackingUrl ||
      (sfx?.status && String(sfx.status).trim()),
    );
    if (!hasAny) return null;
    return {
      trackingNumber,
      trackingUrl,
      status: formatCarrierScanLabel(
        formatCarrierStatus(sfx.status) || sfx.status || null,
      ),
      courier: displayCourierName(item.courier) || "Shadowfax",
      provider: "SHADOWFAX",
    };
  }

  if (
    provider === "SHIPROCKET" ||
    sr?.awbCode ||
    sr?.orderId != null ||
    sr?.shipmentId != null
  ) {
    const trackingNumber =
      sr.awbCode ||
      item.trackingId ||
      data?.trackingId ||
      shipment.trackingId ||
      null;
    const trackingUrl = resolveTrackingUrl(
      sr.trackingUrl,
      trackingNumber,
      "SHIPROCKET",
    );
    const hasAny = Boolean(
      trackingNumber ||
      trackingUrl ||
      sr?.orderId != null ||
      sr?.shipmentId != null ||
      (sr?.status && String(sr.status).trim()),
    );
    if (!hasAny) return null;
    return {
      trackingNumber,
      trackingUrl,
      status: formatCarrierStatus(sr.status) || sr.status || null,
      courier: displayCourierName(item.courier),
      provider: "SHIPROCKET",
    };
  }

  if (isSelfShippingDelivery(data)) {
    const selfShip = getSelfShippingDetails(data);
    const isExternal = isExternalSelfShipping(data);
    const trackingNumber =
      item.trackingId || shipment.trackingId || data?.trackingId || null;
    const trackingUrl =
      isExternal && typeof selfShip.trackingUrl === "string"
        ? selfShip.trackingUrl.trim() || null
        : null;
    const courier = isExternal
      ? displayCourierName(
          selfShip.carrierName || item.courier || shipment.courier,
        ) || (selfShip.carrierName ? String(selfShip.carrierName).trim() : null)
      : null;
    const hasProgress =
      trackingNumber ||
      trackingUrl ||
      courier ||
      (itemStatus &&
        !["CREATED", "CONFIRMED", "CANCELLED"].includes(itemStatus));
    if (!hasProgress) return null;
    return {
      trackingNumber,
      trackingUrl,
      status: formatCarrierScanLabel(
        getKhushStatusLabel(data?.status || item.status),
      ),
      courier,
      selfShipping: true,
      selfShippingMode: isExternal ? "EXTERNAL" : "INTERNAL",
      provider: "SELF_SHIPPING",
    };
  }

  const trackingNumber =
    item.trackingId || data?.trackingId || shipment.trackingId || null;
  const trackingUrl =
    resolveTrackingUrl(
      sfx.trackingUrl || dl.trackingUrl || sr.trackingUrl,
      trackingNumber,
      provider || (isSelfShippingDelivery(data) ? "SELF_SHIPPING" : ""),
    ) || null;
  const hasAny = Boolean(
    trackingNumber ||
    trackingUrl ||
    (item?.courier && displayCourierName(item.courier)),
  );
  if (!hasAny) return null;
  return {
    trackingNumber,
    trackingUrl,
    status: sfx.status || dl.status || sr.status || null,
    courier: displayCourierName(item.courier),
  };
}

function getLatestExchangeRecord(exchange) {
  if (!exchange) return null;
  if (exchange.latestExchange && typeof exchange.latestExchange === "object")
    return exchange.latestExchange;
  const list = Array.isArray(exchange.exchanges) ? exchange.exchanges : [];
  if (!list.length) return null;
  // Prefer newest by updatedAt/createdAt; fallback to first entry.
  const sorted = [...list].sort((a, b) => {
    const ta = new Date(a?.updatedAt || a?.createdAt || 0).getTime();
    const tb = new Date(b?.updatedAt || b?.createdAt || 0).getTime();
    return tb - ta;
  });
  return sorted[0] || null;
}

function getExchangeShipmentTracking(data) {
  const latestExchange = getLatestExchangeRecord(data?.exchange) || {};
  const exCarrier = latestExchange?.carrierTracking || {};
  const mappedReverse = mapSharedCarrierSnapshot(exCarrier.reverse);
  const mappedForward = mapSharedCarrierSnapshot(exCarrier.forward);

  const sr = latestExchange?.shiprocket || {};
  const returnOrder = sr?.returnOrder || null;
  const forwardOrder = sr?.forwardOrder || null;
  const returnPickup = latestExchange?.returnPickup || {};
  const delhiveryReturn = latestExchange?.delhivery?.returnPickup || {};
  const sfxReturn = latestExchange?.shadowfax?.returnPickup || {};
  const manualTrackingId =
    String(returnPickup.manualTrackingId || delhiveryReturn.waybill || "").trim() || null;
  const returnPickupMethod = String(latestExchange?.returnPickupMethod || "").toUpperCase();
  const originalProvider = String(latestExchange?.originalShippingProvider || "").toUpperCase();
  const replacementOrderId =
    latestExchange?.replacementOrderId ||
    data?.exchangeReplacementOrderId ||
    data?.item?.exchangeReplacementOrderId ||
    null;
  const replacementItemId = latestExchange?.replacementItemId || latestExchange?.replacedItem?.itemId || null;

  const blitzReturn = latestExchange?.blitzshipz?.returnPickup || {};
  const blitzReturnId = blitzReturn.awb || blitzReturn.reverseOrderId || null;
  const isBlitzOrder = returnPickupMethod === "BLITZSHIPZ" || originalProvider === "BLITZSHIPZ";
  const returnNumber =
    mappedReverse?.trackingNumber ||
    blitzReturnId ||
    sfxReturn.awb ||
    returnOrder?.awbCode ||
    manualTrackingId ||
    null;
  const forwardNumber = mappedForward?.trackingNumber || forwardOrder?.awbCode || null;

  // A number staff typed for a BlitzShipz order belongs to another courier, so no courier is named.
  const returnProvider = isBlitzOrder && !blitzReturnId ? null :
    mappedReverse?.provider ||
    (blitzReturnId ? "BLITZSHIPZ" : null) ||
    (sfxReturn.awb ? "SHADOWFAX" : null) ||
    (returnPickupMethod.includes("SHADOWFAX") || originalProvider === "SHADOWFAX"
      ? "SHADOWFAX"
      : returnPickupMethod.includes("DELHIVERY") || originalProvider === "DELHIVERY"
        ? "DELHIVERY"
        : returnOrder?.awbCode
          ? "SHIPROCKET"
          : manualTrackingId
            ? "DELHIVERY"
            : "SHIPROCKET");

  const returnTrackingUrl =
    mappedReverse?.trackingUrl ||
    resolveTrackingUrl(
      sfxReturn.trackingUrl || returnOrder?.trackingUrl || delhiveryReturn.trackingUrl,
      returnNumber,
      returnProvider,
    );
  const forwardTrackingUrl =
    mappedForward?.trackingUrl ||
    resolveTrackingUrl(forwardOrder?.trackingUrl, forwardNumber, mappedForward?.provider || "SHIPROCKET");

  const hasReturn = Boolean(returnNumber || returnTrackingUrl || mappedReverse);
  const hasForward = Boolean(forwardNumber || forwardTrackingUrl || mappedForward);

  if (!hasReturn && !hasForward && !replacementOrderId) return null;

  return {
    returnOrder: hasReturn
      ? mappedReverse || {
          trackingNumber: returnNumber,
          status:
            formatCarrierStatus(sfxReturn.status) ||
            formatCarrierStatus(returnPickup.status) ||
            getExchangeDocStatusLabel(latestExchange.status) ||
            formatCarrierStatus(returnOrder?.status) ||
            null,
          courier: ["SHADOWFAX", "BLITZSHIPZ"].includes(returnProvider) ? getProviderLabel(returnProvider) : displayCourierName(returnOrder?.courierName),
          trackingUrl: returnTrackingUrl,
          provider: returnProvider,
        }
      : null,
    forwardOrder: hasForward
      ? mappedForward || {
          trackingNumber: forwardNumber,
          status: formatCarrierStatus(forwardOrder?.status) || null,
          courier: displayCourierName(forwardOrder?.courierName),
          trackingUrl: forwardTrackingUrl,
          provider: "SHIPROCKET",
        }
      : null,
    replacementOrder: replacementOrderId
      ? { orderId: replacementOrderId, itemId: replacementItemId }
      : null,
  };
}

function getPrimaryExchangeLeg(exchangeTracking, currentStatus) {
  const forwardHasTracking = Boolean(
    exchangeTracking?.forwardOrder?.trackingUrl ||
    exchangeTracking?.forwardOrder?.trackingNumber,
  );
  const returnHasTracking = Boolean(
    exchangeTracking?.returnOrder?.trackingUrl ||
    exchangeTracking?.returnOrder?.trackingNumber,
  );

  // If backend has already created forward tracking, prefer that for primary tracking display.
  if (forwardHasTracking) return "forward";

  // Otherwise keep showing return pickup tracking while exchange is in reverse-flow stages.
  if (returnHasTracking) return "return";

  // Fallback to status-based default when links are still being generated.
  return [
    "EXCHANGE_SHIPPED",
    "EXCHANGE_OUT_FOR_DELIVERY",
    "EXCHANGE_DELIVERED",
    "EXCHANGE_COMPLETED",
  ].includes(currentStatus)
    ? "forward"
    : "return";
}

function formatStepperDate(dateVal) {
  if (!dateVal) return "";
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return "";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `On ${day}/${month}/${year}`;
}

function formatOrderDateTime(dateVal) {
  if (!dateVal) return "";
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return "";
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const date = d.getDate();
  const month = months[d.getMonth()];
  const year = d.getFullYear();
  const h = d.getHours() % 12 || 12;
  const min = String(d.getMinutes()).padStart(2, "0");
  const ampm = d.getHours() >= 12 ? "PM" : "AM";
  return `${date} ${month} ${year}, ${h}:${min} ${ampm}`;
}

function getStepStatus(statusHistory, currentStatus, step) {
  const statusUpper = (currentStatus || "").toUpperCase();
  const stepIndex = STEPPER.findIndex((s) => s.key === step.key);
  const completedStatuses = STEPPER.slice(0, stepIndex + 1).flatMap(
    (s) => s.statuses,
  );
  const isCompleted = completedStatuses.some((s) => statusUpper === s);
  const record = (statusHistory || []).find((r) =>
    step.statuses.includes((r.status || "").toUpperCase()),
  );
  return {
    completed: isCompleted,
    date: record?.createdAt
      ? formatStepperDate(record.createdAt)
      : isCompleted
        ? formatStepperDate(new Date())
        : "",
  };
}

/** Current step index (0-5) for progress bar; maps ORDER_STATUS_ENUM to stepper step */
function getCurrentStepIndex(currentStatus) {
  const statusUpper = (currentStatus || "").toUpperCase();
  for (let i = STEPPER.length - 1; i >= 0; i--) {
    if (STEPPER[i].statuses.includes(statusUpper)) return i;
  }
  return 0;
}

function getExchangeStepStatus(statusHistory, currentStatus, step) {
  const statusUpper = (currentStatus || "").toUpperCase();
  const stepIndex = EXCHANGE_STEPPER.findIndex((s) => s.key === step.key);
  const completedStatuses = EXCHANGE_STEPPER.slice(0, stepIndex + 1).flatMap(
    (s) => s.statuses,
  );
  const isCompleted = completedStatuses.some((s) => statusUpper === s);
  const record = (statusHistory || []).find((r) =>
    step.statuses.includes((r.status || "").toUpperCase()),
  );
  return {
    completed: isCompleted,
    date: record?.createdAt
      ? formatStepperDate(record.createdAt)
      : isCompleted
        ? formatStepperDate(new Date())
        : "",
  };
}

function getCurrentExchangeStepIndex(currentStatus) {
  const statusUpper = (currentStatus || "").toUpperCase();
  for (let i = EXCHANGE_STEPPER.length - 1; i >= 0; i--) {
    if (EXCHANGE_STEPPER[i].statuses.includes(statusUpper)) return i;
  }
  return 0;
}

function isSameStatusLabel(left, right) {
  if (!left || !right) return false;
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

function OrderItemStatusHistory({
  history,
  carrierTracking,
  itemStatus,
  carrierUpdatedAt,
}) {
  const historyContext = {
    status: itemStatus,
    itemStatus,
    carrierTracking: carrierTracking
      ? {
          ...carrierTracking,
          updatedAt: carrierUpdatedAt,
        }
      : null,
  };
  const entries = buildStatusHistoryTimeline(history, historyContext);
  if (!entries.length) return null;

  let lastShownAwb = null;

  return (
    <div className="mb-6 rounded-lg border border-gray-200 bg-white px-4 py-4 sm:px-5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-gray-900 mb-4">
        Status updates
      </p>
      <ol className="m-0 list-none space-y-0">
        {entries.map(({ entry, label, notes, trackingId, idx }, listIdx) => {
          const showNotes =
            notes &&
            !/webhook:/i.test(notes) &&
            !/shadowfax order manifested/i.test(notes) &&
            !/^payment confirmed/i.test(notes) &&
            label.toLowerCase() !== notes.toLowerCase();
          const when = entry.createdAt
            ? formatOrderDateTime(entry.createdAt)
            : "";
          const isLast = listIdx === entries.length - 1;
          const showAwb = Boolean(trackingId && trackingId !== lastShownAwb);
          if (showAwb) lastShownAwb = trackingId;
          return (
            <li key={`${entry.createdAt}-${entry.status}-${idx}`} className="flex gap-3">
              <div className="flex w-5 flex-col items-center self-stretch pt-0.5">
                <div className="w-2.5 h-2.5 rounded-full shrink-0 bg-gray-900" />
                {!isLast ? (
                  <div className="my-1 w-px flex-1 min-h-4 bg-gray-200" />
                ) : null}
              </div>
              <div className={`min-w-0 flex-1 ${isLast ? "pb-0" : "pb-4"}`}>
                <p className="text-sm font-semibold text-gray-900">{label}</p>
                {when ? (
                  <p className="text-[11px] text-gray-500 mt-0.5">{when}</p>
                ) : null}
                {showAwb ? (
                  <p className="text-xs text-gray-600 mt-1 font-mono">
                    AWB / Ref: {trackingId}
                    {entry.courier ? ` · ${entry.courier}` : ""}
                  </p>
                ) : entry.courier && !showAwb ? (
                  <p className="text-xs text-gray-600 mt-1">{entry.courier}</p>
                ) : null}
                {showNotes ? (
                  <p className="text-xs text-gray-600 mt-1">{notes}</p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function OrderStatusStepper({
  steps,
  currentStepIndex,
  statusHistory,
  currentStatus,
  resolveStepStatus,
}) {
  const progressPercent =
    steps.length > 0 ? ((currentStepIndex + 1) / steps.length) * 100 : 0;
  const horizontalMinWidth = Math.max(640, steps.length * 96);

  const renderCircle = (reached) => (
    <div
      className={`w-5 h-5 rounded-full shrink-0 border-2 flex items-center justify-center ${
        reached ? "bg-black border-black" : "bg-gray-300 border-gray-400"
      }`}
    >
      {reached && <Check className="h-3 w-3 text-white" strokeWidth={3} aria-hidden />}
    </div>
  );

  return (
    <>
      {/* Phone: vertical timeline - readable at 320px without overlapping labels */}
      <div className="mb-8 md:hidden">
        <ol className="m-0 list-none p-0">
          {steps.map((step, idx) => {
            const reached = currentStepIndex >= idx;
            const { date } = resolveStepStatus(
              statusHistory,
              currentStatus,
              step,
            );
            const isLast = idx === steps.length - 1;
            return (
              <li key={step.key} className="flex gap-3">
                <div className="flex w-5 flex-col items-center self-stretch">
                  {renderCircle(reached)}
                  {!isLast && (
                    <div
                      className={`my-1 w-0.5 flex-1 min-h-5 rounded-full ${
                        currentStepIndex > idx ? "bg-black" : "bg-gray-200"
                      }`}
                    />
                  )}
                </div>
                <div className={`min-w-0 flex-1 ${isLast ? "" : "pb-3"}`}>
                  <p
                    className={`text-xs font-medium leading-snug ${
                      reached ? "text-black" : "text-gray-500"
                    }`}
                  >
                    {step.label}
                  </p>
                  {date && reached && (
                    <p className="mt-0.5 text-[10px] leading-snug text-gray-500">
                      {date}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      {/* md+: horizontal stepper; scroll on narrower tablets */}
      <div className="mb-8 hidden overflow-x-auto pb-1 md:block lg:overflow-visible -mx-1 px-1">
        <div
          className="relative lg:min-w-0"
          style={{ minWidth: horizontalMinWidth }}
        >
          <div className="absolute left-0 right-0 top-[10px] h-2 w-full -translate-y-1/2 rounded-full bg-gray-200" />
          <div
            className="absolute left-0 top-[10px] h-2 -translate-y-1/2 rounded-full bg-black transition-all duration-500 ease-out"
            style={{ width: `${progressPercent}%` }}
          />
          <div className="relative z-10 flex flex-nowrap justify-between gap-0">
            {steps.map((step, idx) => {
              const reached = currentStepIndex >= idx;
              const { date } = resolveStepStatus(
                statusHistory,
                currentStatus,
                step,
              );
              return (
                <div
                  key={step.key}
                  className="flex w-[5.5rem] shrink-0 flex-col items-center px-0.5 lg:min-w-0 lg:w-auto lg:flex-1"
                >
                  {renderCircle(reached)}
                  <p
                    className={`mt-1.5 text-center text-[10px] font-medium leading-tight lg:text-xs ${
                      reached ? "text-black" : "text-gray-500"
                    }`}
                  >
                    {step.label}
                  </p>
                  {date && reached && (
                    <p className="mt-0.5 text-center text-[9px] leading-tight text-gray-500 lg:text-[10px]">
                      {date}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

function isDeliveryStepperRelevant(currentStatus) {
  const statusUpper = (currentStatus || "").toUpperCase();
  if (statusUpper === "CANCELLED") return false;
  if (EXCHANGE_STATUSES.includes(statusUpper)) return false;
  if (RETURN_ITEM_STATUSES.has(statusUpper)) return false;
  if (statusUpper === "REFUNDED") return false;
  return true;
}

function getReturnStepStatus(statusHistory, currentStepIndex, step, stepIndex) {
  const reached = getReturnStepCompletion(currentStepIndex, stepIndex);
  const record = findReturnStepHistory(statusHistory, step);
  return {
    completed: reached,
    date: record?.createdAt
      ? formatStepperDate(record.createdAt)
      : reached
        ? formatStepperDate(new Date())
        : "",
  };
}

function isExchangeInProgress(exchange) {
  const latestExchange = getLatestExchangeRecord(exchange);
  if (!exchange?.hasExchange || !latestExchange?.status) return false;
  const s = (latestExchange.status || "").toLowerCase().replace(/_/g, "");
  const inProgress = IN_PROGRESS_EXCHANGE_STATUSES.map((x) =>
    x.toLowerCase().replace(/_/g, ""),
  );
  return inProgress.some((x) => s.includes(x) || x.includes(s));
}

export default function TrackOrderPage() {
  const { orderId, itemId } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Which size this page is about, when the order has the same product twice.
  const lineSku = searchParams.get("sku") || null;
  // Which actions this line allows right now; filled in during render, read by the ?action effect.
  const actionGateRef = useRef({ cancel: false, exchange: false, return: false });
  // Opened from a support chat link (?action=...): the requested form must not be covered by the review pop-up.
  const openedForActionRef = useRef(Boolean(searchParams.get("action")));
  const { user, isAuthenticated } = useAuth();
  const { openSupportChat } = useSupportChat();
  const pincodeRedux = useSelector((s) => s?.location?.pincode) ?? null;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    trackEvent({
      eventType: "order_tracking_view",
      orderId: orderId ? String(orderId) : undefined,
      itemId: itemId ? String(itemId) : undefined,
    });
  }, [orderId, itemId]);

  // Review state (per item for current user)
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState(null);
  const [review, setReview] = useState(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewText, setReviewText] = useState("");
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewEditing, setReviewEditing] = useState(false);
  const [reviewImages, setReviewImages] = useState([]);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);

  // Active policies (fetched from backend); if unavailable we fall back to local defaults above.
  const [cancelPolicy, setCancelPolicy] = useState(null);
  const [exchangePolicy, setExchangePolicy] = useState(null);

  const [cancelStep, setCancelStep] = useState(0);
  const [selectedCancelItemId, setSelectedCancelItemId] = useState(null);
  // Same product can be on several lines (sizes); the sku names the exact line to cancel.
  const [selectedCancelSku, setSelectedCancelSku] = useState(null);
  const [cancelReason, setCancelReason] = useState(FALLBACK_CANCEL_REASONS[0]);
  const [cancelSubmitting, setCancelSubmitting] = useState(false);
  const [cancelError, setCancelError] = useState(null);
  const [policyAccepted, setPolicyAccepted] = useState(false);

  const [exchangeStep, setExchangeStep] = useState(0);
  const [exchangeQuantity, setExchangeQuantity] = useState(1);
  const [selectedExchangeItemId, setSelectedExchangeItemId] = useState(null);
  const [exchangeReason, setExchangeReason] = useState(
    FALLBACK_EXCHANGE_REASONS[0],
  );
  const [exchangeDesiredSize, setExchangeDesiredSize] = useState("");
  const [exchangeDesiredColor, setExchangeDesiredColor] = useState("");
  const [exchangeItemDetails, setExchangeItemDetails] = useState(null);
  const [exchangeItemLoading, setExchangeItemLoading] = useState(false);
  const [exchangeImages, setExchangeImages] = useState([]);
  const exchangeImageInputRef = useRef(null);
  const [exchangeSubmitting, setExchangeSubmitting] = useState(false);
  const [exchangeError, setExchangeError] = useState(null);
  const [exchangePolicyAccepted, setExchangePolicyAccepted] = useState(false);

  const [returnPolicy, setReturnPolicy] = useState(null);
  const [activeReturn, setActiveReturn] = useState(null);
  const [returnStep, setReturnStep] = useState(0);
  const [returnReasonKey, setReturnReasonKey] = useState("SIZE");
  const [returnDescription, setReturnDescription] = useState("");
  const [returnVideoFile, setReturnVideoFile] = useState(null);
  const [returnImages, setReturnImages] = useState([]);
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState(null);
  const [returnPolicyAccepted, setReturnPolicyAccepted] = useState(false);

  const [invoiceDownloading, setInvoiceDownloading] = useState(false);
  const [invoiceError, setInvoiceError] = useState(null);
  const [invoiceAccordionOpen, setInvoiceAccordionOpen] = useState(false);

  const userName = user?.name || user?.firstName || "Customer";
  const currentUserId = user?._id || user?.id || user?.userId;

  const loadActiveReturnForItem = (orderIdVal, itemIdVal, skuVal = lineSku) => {
    if (!orderIdVal || !itemIdVal) {
      setActiveReturn(null);
      return Promise.resolve(null);
    }
    return returnService
      .getMyReturns({ page: 1, limit: 50 })
      .then((res) => {
        const body = res?.data?.data ?? res?.data ?? {};
        const list = body.returns || body.items || [];
        const match = (Array.isArray(list) ? list : []).find((row) => {
          const rowOrderId = String(row?.orderId || "");
          const rowItemId = String(row?.item?.itemId || row?.itemId || "");
          return (
            rowOrderId === String(orderIdVal) &&
            rowItemId === String(itemIdVal) &&
            (!skuVal || !row?.item?.sku || row.item.sku === skuVal)
          );
        });
        setActiveReturn(match || null);
        return match || null;
      })
      .catch(() => {
        setActiveReturn(null);
        return null;
      });
  };

  const handleDownloadInvoice = () => {
    if (!orderId || !itemId) return;
    setInvoiceError(null);
    setInvoiceDownloading(true);
    orderService
      .downloadInvoice(orderId, itemId)
      .then(() => setInvoiceDownloading(false))
      .catch((err) => {
        setInvoiceError(
          err?.response?.data?.message ||
            err?.message ||
            "Failed to download invoice",
        );
        setInvoiceDownloading(false);
      });
  };

  useEffect(() => {
    if (!isAuthenticated || !orderId || !itemId) {
      setLoading(false);
      return;
    }
    debugLog("[TrackOrder] REQ getOrderItemById", { orderId, itemId });
    orderService
      .getOrderItemById(orderId, itemId, lineSku)
      .then((res) => {
        debugLog("[TrackOrder] RES getOrderItemById", res?.data);
        const payload = res?.data?.data ?? res?.data;
        setData(payload);
        setSelectedCancelItemId(payload?.itemId ?? null);
        setSelectedCancelSku(payload?.sku ?? payload?.item?.sku ?? null);
        // After we know the item and status, try loading existing review (if any)
        const status = (payload?.status || "").toUpperCase();
        const resolvedItemId = payload?.itemId ?? itemId;
        if (status === "DELIVERED" && resolvedItemId && currentUserId) {
          loadUserReviewForItem(resolvedItemId, currentUserId);
        } else {
          setReview(null);
        }
        loadActiveReturnForItem(orderId, resolvedItemId ?? itemId, payload?.sku || payload?.item?.sku || lineSku);
      })
      .catch((err) => {
        debugLog(
          "[TrackOrder] ERR getOrderItemById",
          err?.response?.data ?? err?.message,
        );
        setError(
          err?.response?.data?.message ??
            err?.message ??
            "Failed to load order details",
        );
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, orderId, itemId, lineSku, currentUserId]);

  // Helper to load current user's review for an item
  const loadUserReviewForItem = (resolvedItemId, currentUserIdVal) => {
    setReviewLoading(true);
    setReviewError(null);
    reviewsService
      .getByItem(resolvedItemId, { page: 1, limit: 50 })
      .then((res) => {
        const payload = res?.data?.data ?? res?.data;
        const list = payload?.reviews ?? payload?.data ?? [];
        const myReview = (list || []).find((r) => {
          const uid = r?.userId?._id || r?.userId?.id || r?.userId || r?.user;
          return (
            uid && currentUserIdVal && String(uid) === String(currentUserIdVal)
          );
        });
        if (myReview) {
          setReview(myReview);
          setReviewRating(Number(myReview.rating) || 5);
          setReviewText(myReview.description || "");
          setReviewModalOpen(false);
        } else {
          setReview(null);
          setReviewRating(5);
          setReviewText("");
          // Auto-open review modal when delivered and user has not posted a review yet
          // (skipped when the page was opened for a return/exchange/cancel form).
          if (!openedForActionRef.current) setReviewModalOpen(true);
        }
      })
      .catch((err) => {
        setReviewError(
          err?.response?.data?.message ??
            err?.message ??
            "Failed to load review",
        );
      })
      .finally(() => setReviewLoading(false));
  };

  const handleSubmitReview = (e) => {
    e?.preventDefault?.();
    if (!data?.itemId || !currentUserId) return;
    setReviewSubmitting(true);
    setReviewError(null);
    const commonPayload = {
      rating: reviewRating,
      description: reviewText?.trim() || "",
      files: reviewImages,
    };
    const promise = review
      ? reviewsService.update(review._id || review.id, commonPayload)
      : reviewsService.create({ ...commonPayload, itemId: data.itemId });

    promise
      .then((res) => {
        const payload = res?.data?.data ?? res?.data;
        setReview(payload ?? null);
        setReviewEditing(false);
        setReviewModalOpen(false);
      })
      .catch((err) => {
        setReviewError(
          err?.response?.data?.message ??
            err?.message ??
            "Failed to submit review",
        );
      })
      .finally(() => setReviewSubmitting(false));
  };

  const handleDeleteReview = () => {
    if (!review?._id && !review?.id) return;
    if (!window.confirm("Delete your review for this item?")) return;
    setReviewSubmitting(true);
    setReviewError(null);
    reviewsService
      .delete(review._id || review.id)
      .then(() => {
        setReview(null);
        setReviewRating(5);
        setReviewText("");
        setReviewImages([]);
        setReviewModalOpen(false);
      })
      .catch((err) => {
        setReviewError(
          err?.response?.data?.message ??
            err?.message ??
            "Failed to delete review",
        );
      })
      .finally(() => setReviewSubmitting(false));
  };

  // Load active cancellation & exchange policies once (for reasons + policy copy)
  useEffect(() => {
    if (!isAuthenticated) return;

    policyService
      .getActiveCancellation()
      .then((res) => {
        debugLog("[TrackOrder] RES getActiveCancellation", res?.data);
        const payload = res?.data?.data ?? res?.data;
        if (payload) setCancelPolicy(payload);
      })
      .catch(() => {
        setCancelPolicy(null);
      });

    policyService
      .getActiveExchange()
      .then((res) => {
        debugLog("[TrackOrder] RES getActiveExchange", res?.data);
        const payload = res?.data?.data ?? res?.data;
        if (payload) setExchangePolicy(payload);
      })
      .catch(() => {
        setExchangePolicy(null);
      });

    policyService
      .getActiveReturn()
      .then((res) => {
        const payload = res?.data?.data ?? res?.data;
        if (payload) setReturnPolicy(payload);
      })
      .catch(() => {
        setReturnPolicy(null);
      });
  }, [isAuthenticated]);

  useEffect(() => {
    if (exchangeStep === 1 && data?.item?.quantity != null) {
      const maxQty = Math.max(1, Number(data.item.quantity) || 1);
      setExchangeQuantity((prev) => (prev > maxQty ? maxQty : prev));
    }
  }, [exchangeStep, data?.item?.quantity]);

  useEffect(() => {
    if (exchangeStep !== 3 || !selectedExchangeItemId) {
      if (exchangeStep !== 3) setExchangeItemDetails(null);
      return;
    }
    setExchangeItemLoading(true);
    setExchangeItemDetails(null);
    setExchangeDesiredSize("");
    setExchangeDesiredColor("");
    const id =
      typeof selectedExchangeItemId === "string"
        ? selectedExchangeItemId
        : selectedExchangeItemId?.toString?.();
    // Prefer pincode from Redux location slice; fallback to order's delivery pincode if available.
    const pinFromOrder =
      data?.shipment?.deliveryPincode ??
      data?.item?.delivery?.pincode ??
      data?.deliveryPincode ??
      null;
    const pinCodeParam = pincodeRedux || pinFromOrder || null;
    itemsService
      // Use same param name pattern as ProductPage (`pincode`) so backend returns pincode-based availability.
      .getById(id, pinCodeParam ? { pincode: String(pinCodeParam) } : {})
      .then((res) => {
        const data = res?.data?.data ?? res?.data;
        const item = data?.item ?? data;
        setExchangeItemDetails(item || null);
        // Preselect first color (for better UX), but keep size unselected so user must choose it.
        if (item?.variants?.length) {
          const firstVariant = item.variants[0];
          setExchangeDesiredColor(firstVariant?.color?.name ?? "");
          setExchangeDesiredSize("");
        }
      })
      .catch(() => setExchangeItemDetails(null))
      .finally(() => setExchangeItemLoading(false));
  }, [
    exchangeStep,
    selectedExchangeItemId,
    pincodeRedux,
    data?.shipment?.deliveryPincode,
    data?.item?.delivery?.pincode,
    data?.deliveryPincode,
  ]);

  const openCancelModal = () => {
    setCancelError(null);
    setPolicyAccepted(false);
    setCancelStep(1);
    setSelectedCancelItemId(data?.itemId ?? null);
    setSelectedCancelSku(data?.sku ?? data?.item?.sku ?? null);
    // When policy is loaded, default to its first reason; otherwise fallback.
    const reasons = (cancelPolicy?.cancellationReasons || []).filter(Boolean);
    setCancelReason((reasons[0] || FALLBACK_CANCEL_REASONS[0]) ?? "");
  };

  const closeCancelModal = () => {
    setCancelStep(0);
    setCancelError(null);
    if (cancelStep === 3) {
      orderService
        .getOrderItemById(orderId, itemId, lineSku)
        .then((res) => {
          const payload = res?.data?.data ?? res?.data;
          setData(payload);
        })
        .catch(() => {});
    }
  };

  const cancelModalContinue = () => {
    if (cancelStep === 1) {
      setPolicyAccepted(false);
      setCancelStep(2);
      return;
    }
    if (cancelStep === 2) {
      setCancelError(null);
      setCancelSubmitting(true);
      cancellationService
        .cancelOrderItem({
          orderId,
          itemId: selectedCancelItemId,
          ...(selectedCancelSku ? { sku: selectedCancelSku } : {}),
          reason: cancelReason,
          couponIssued: true,
        })
        .then(() => {
          setCancelStep(0);
          setCancelError(null);
          navigateToOrderCancelled(navigate, {
            orderId,
            itemId: selectedCancelItemId,
            reason: cancelReason,
            paymentMode: resolvePaymentMode(data),
            isCod: isCodPayment(data),
          });
        })
        .catch((err) => {
          setCancelError(
            err?.response?.data?.message ??
              err?.message ??
              "Failed to cancel item",
          );
        })
        .finally(() => setCancelSubmitting(false));
    }
  };

  const returnReasonOptions = getReturnReasonOptions(returnPolicy);
  const selectedReturnReason =
    returnReasonOptions.find((r) => r.key === returnReasonKey) ||
    returnReasonOptions[0];

  const openReturnModal = () => {
    setReturnError(null);
    setReturnPolicyAccepted(false);
    setReturnDescription("");
    setReturnVideoFile(null);
    setReturnImages([]);
    setReturnStep(1);
    const first = returnReasonOptions[0];
    setReturnReasonKey(first?.key || "SIZE");
  };

  const closeReturnModal = () => {
    const wasSuccess = returnStep === 3;
    setReturnStep(0);
    setReturnError(null);
    setReturnVideoFile(null);
    setReturnImages([]);
    if (wasSuccess) {
      orderService
        .getOrderItemById(orderId, itemId, lineSku)
        .then((res) => {
          const payload = res?.data?.data ?? res?.data;
          setData(payload);
        })
        .catch(() => {});
      loadActiveReturnForItem(orderId, itemId);
    }
  };

  const returnModalContinue = () => {
    if (returnStep === 1) {
      setReturnError(null);
      setReturnStep(2);
      return;
    }
    if (returnStep === 2) {
      if (returnImages.length < 3) {
        setReturnError("Please upload at least 3 product evidence images.");
        return;
      }
      if (returnImages.length > 5) {
        setReturnError("Maximum 5 product evidence images allowed.");
        return;
      }
      if (selectedReturnReason?.requiresUnboxingVideo && !returnVideoFile) {
        setReturnError("Please upload an uncut unboxing video for this reason.");
        return;
      }
      setReturnError(null);
      setReturnSubmitting(true);
      returnService
        .createReturnRequest(
          {
            orderId,
            itemId: data?.itemId ?? itemId,
            sku: data?.sku || data?.item?.sku || lineSku || undefined,
            reason: returnReasonKey,
            description: returnDescription,
          },
          returnVideoFile,
          returnImages,
        )
        .then(() => {
          setReturnStep(3);
          setReturnError(null);
        })
        .catch((err) => {
          setReturnError(
            err?.response?.data?.message ??
              err?.message ??
              "Failed to submit return request",
          );
        })
        .finally(() => setReturnSubmitting(false));
    }
  };

  const openExchangeModal = () => {
    setExchangeQuantity(1);
    setExchangeError(null);
    setExchangePolicyAccepted(false);
    setExchangeStep(1);
    setSelectedExchangeItemId(data?.itemId ?? null);
    const reasons = (exchangePolicy?.exchangeReasons || []).filter(Boolean);
    setExchangeReason((reasons[0] || FALLBACK_EXCHANGE_REASONS[0]) ?? "");
    setExchangeDesiredSize("");
    setExchangeDesiredColor("");
    setExchangeImages([]);
  };

  const addExchangeImageFiles = (fileList) => {
    const incoming = Array.from(fileList || []).filter((file) =>
      String(file.type || "").startsWith("image/"),
    );
    if (!incoming.length) return;
    setExchangeImages((prev) => {
      const next = [...prev];
      for (const file of incoming) {
        if (next.length >= EXCHANGE_IMAGE_MAX) break;
        next.push(file);
      }
      return next;
    });
    setExchangeError(null);
  };

  const removeExchangeImageAt = (index) => {
    setExchangeImages((prev) => prev.filter((_, i) => i !== index));
    setExchangeError(null);
  };

  const closeExchangeModal = () => {
    const wasSuccess = exchangeStep === 5;
    setExchangeStep(0);
    setExchangeError(null);
    if (wasSuccess) {
      orderService
        .getOrderItemById(orderId, itemId, lineSku)
        .then((res) => {
          const payload = res?.data?.data ?? res?.data;
          setData(payload);
        })
        .catch(() => {});
    }
  };

  const exchangeModalContinue = () => {
    if (exchangeStep === 1) {
      setExchangeStep(2);
      return;
    }
    if (exchangeStep === 2) {
      setExchangeStep(3);
      return;
    }
    if (exchangeStep === 3) {
      if (!exchangeDesiredColor.trim() || !exchangeDesiredSize.trim()) {
        setExchangeError("Please select size and color.");
        return;
      }
      setExchangeError(null);
      setExchangeStep(4);
      return;
    }
    if (exchangeStep === 4) {
      if (exchangeImages.length < EXCHANGE_IMAGE_MIN) {
        setExchangeError(`Please upload ${EXCHANGE_IMAGE_MIN} images.`);
        return;
      }
      if (exchangeImages.length > EXCHANGE_IMAGE_MAX) {
        setExchangeError(`Maximum ${EXCHANGE_IMAGE_MAX} images allowed.`);
        return;
      }
      setExchangeError(null);
      setExchangeSubmitting(true);
      const selectedEntry = bookedItems.find(
        (e) => e.itemId?.toString() === selectedExchangeItemId?.toString(),
      );
      const selectedItemQuantity = Math.max(
        1,
        Number(selectedEntry?.item?.quantity) || 1,
      );
      const quantityToSend = Math.min(exchangeQuantity, selectedItemQuantity);
      const selectedVariant = exchangeItemDetails?.variants?.find(
        (v) => v.color?.name === exchangeDesiredColor,
      );
      const selectedSizeObj = selectedVariant?.sizes?.find(
        (s) => String(s.size ?? "").trim() === exchangeDesiredSize.trim(),
      );
      const variantImageUrl =
        selectedVariant?.images?.[0]?.url ||
        selectedVariant?.imageUrl ||
        exchangeItemDetails?.imageUrl ||
        data?.item?.variant?.imageUrl ||
        "";
      const unitPriceValue =
        selectedSizeObj?.price ??
        selectedVariant?.price ??
        exchangeItemDetails?.discountedPrice ??
        exchangeItemDetails?.price ??
        data?.item?.unitPrice;
      const fallbackSku = data?.item?.variant?.sku || data?.item?.sku || "";
      const fallbackColor =
        data?.item?.variant?.color || exchangeDesiredColor.trim();
      const fallbackSize =
        data?.item?.variant?.size || exchangeDesiredSize.trim();
      const fallbackHex = data?.item?.variant?.hex || "#FFFFFF";
      const replacedItem = {
        itemId:
          exchangeItemDetails?._id ||
          exchangeItemDetails?.id ||
          selectedExchangeItemId,
        sku: selectedSizeObj?.sku || selectedVariant?.sku || fallbackSku,
        variant: {
          color: exchangeDesiredColor.trim() || fallbackColor,
          size: exchangeDesiredSize.trim() || fallbackSize,
          sku: selectedSizeObj?.sku || selectedVariant?.sku || fallbackSku,
          hex: selectedVariant?.color?.hex || fallbackHex,
          imageUrl: variantImageUrl,
        },
        unitPrice: Number(unitPriceValue ?? 0),
      };
      if (
        !replacedItem.itemId ||
        !replacedItem.sku ||
        !replacedItem.variant.color ||
        !replacedItem.variant.size ||
        !replacedItem.variant.sku ||
        !replacedItem.variant.imageUrl ||
        !(replacedItem.unitPrice > 0)
      ) {
        setExchangeError(
          "Unable to prepare replaced item details. Please reselect color and size.",
        );
        setExchangeSubmitting(false);
        return;
      }
      debugLog("[TrackOrder][ExchangeCreatePayload]", {
        orderId,
        itemId: selectedExchangeItemId,
        quantityToExchange: quantityToSend,
        reason: exchangeReason?.trim() || "Exchange requested",
        desiredSize: exchangeDesiredSize.trim() || undefined,
        desiredColor: exchangeDesiredColor.trim() || undefined,
        replacedItem,
      });
      exchangeService

        .createExchangeRequest(
          {
            orderId,
            itemId: selectedExchangeItemId,
            sku: data?.sku || data?.item?.sku || lineSku || undefined,
            quantityToExchange: quantityToSend,
            reason: exchangeReason?.trim() || "Exchange requested",
            desiredSize: exchangeDesiredSize.trim() || undefined,
            desiredColor: exchangeDesiredColor.trim() || undefined,
            replacedItem,
          },
          exchangeImages,
        )
        .then(() => {
          setExchangeStep(5);
        })
        .catch((err) => {
          setExchangeError(
            err?.response?.data?.message ??
              err?.message ??
              "Failed to create exchange request",
          );
        })
        .finally(() => setExchangeSubmitting(false));
    }
  };

  // Support chat links (?action=return|exchange|cancel) open the matching form once the
  // order has loaded — only when that action is allowed for this line. The param is then cleared.
  useEffect(() => {
    const action = String(searchParams.get("action") || "").toLowerCase();
    if (!action || loading || !data) return;
    const gate = actionGateRef.current || {};
    if (action === "cancel" && gate.cancel) openCancelModal();
    else if (action === "exchange" && gate.exchange) openExchangeModal();
    else if (action === "return" && gate.return) openReturnModal();
    const next = new URLSearchParams(searchParams);
    next.delete("action");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, loading, data, activeReturn]);

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-gray-100 pt-24 pb-12">
        <div className="container mx-auto px-4 py-16 text-center">
          <p className="text-gray-600">Please sign in to track your order.</p>
          <Link
            to={ROUTES.AUTH}
            className="mt-4 inline-block text-black font-semibold uppercase hover:underline"
          >
            Sign in
          </Link>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-100 pt-24 pb-12">
        <div className="container mx-auto px-4 py-16 text-center">
          <p className="text-gray-600">Loading order details...</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-gray-100 pt-24 pb-12">
        <div className="container mx-auto px-4 py-16 text-center">
          <p className="text-red-600">{error || "Order not found."}</p>
          <Link
            to={ROUTES.ORDERS}
            className="mt-4 inline-block text-black font-semibold uppercase hover:underline"
          >
            Back to orders
          </Link>
        </div>
      </div>
    );
  }

  const item = data.item || {};
  const brand = item.brandName || item.brand || "-";
  const name = item.name || item.shortDescription || "-";
  const imageUrl = item.variant?.imageUrl ?? "";
  const baseTrackingId = data.shipment?.trackingId || data.trackingId || null;
  const deliveryType =
    data?.item?.delivery?.type ||
    data?.shipment?.deliveryType ||
    data?.deliveryType ||
    null;
  const isNormalDelivery = isNormalDeliveryType(deliveryType);
  const currentStatus = (data.status || "").toUpperCase();
  const exchangeTracking = getExchangeShipmentTracking(data);
  const latestExchange = getLatestExchangeRecord(data?.exchange);
  const inExchangeFlow = EXCHANGE_STATUSES.includes(currentStatus);
  const primaryExchangeLeg = getPrimaryExchangeLeg(
    exchangeTracking,
    currentStatus,
  );
  const primaryExchangeOrder =
    primaryExchangeLeg === "forward"
      ? exchangeTracking?.forwardOrder
      : exchangeTracking?.returnOrder;

  // Override normal tracking with exchange tracking once exchange flow starts.
  const trackingId = inExchangeFlow
    ? primaryExchangeOrder?.trackingNumber || baseTrackingId || null
    : null;

  const normalCourierTracking = isNormalDelivery
    ? getShipmentTrackingFromOrderItem(data)
    : null;
  const isSelfShippedOrder = isNormalDelivery && isSelfShippingDelivery(data);
  const isExternalSelfShippingOrder =
    isSelfShippedOrder && normalCourierTracking?.selfShippingMode === "EXTERNAL";

  const displayTrackingId = inExchangeFlow
    ? trackingId
    : normalCourierTracking?.trackingNumber || baseTrackingId || null;

  const shipmentTracking = inExchangeFlow
    ? primaryExchangeOrder
      ? {
          trackingNumber: primaryExchangeOrder.trackingNumber,
          trackingUrl: primaryExchangeOrder.trackingUrl,
          status: primaryExchangeOrder.status || null,
          courier: primaryExchangeOrder.courier || null,
        }
      : null
    : normalCourierTracking;

  const orderNo = data.orderId || "—";
  const statusHistory = data.statusHistory || [];
  const otherItems = data.otherItemsInOrder || [];
  const currentItemIdStr = (data.itemId ?? itemId)?.toString();
  const allBookedEntries = [
    { item, itemId: data.itemId, sku: data.sku || item.sku || null },
  ].concat(
    otherItems.map((o) => ({
      item: {
        ...(o.item || {}),
        name: o.name,
        shortDescription: o.shortDescription,
      },
      itemId: o.itemId,
      sku: o.sku || o.item?.sku || null,
    })),
  );
  // Deduplicate by item + size so the same line does not appear twice
  const seenIds = new Set();
  const bookedItems = allBookedEntries.filter((entry) => {
    if (!entry.itemId) return false;
    const id = `${entry.itemId}|${entry.sku || ""}`;
    if (seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  });
  // Other line items in the same order (exclude the item currently being tracked)
  const otherBookedItemsForList = bookedItems.filter(
    (entry) =>
      entry.itemId?.toString() !== currentItemIdStr ||
      entry.sku !== bookedItems[0]?.sku,
  );
  const showBookedItemsSection = otherBookedItemsForList.length > 0;
  const isCancellable = data.isCancellable === true;
  const showCancelOrderButton =
    isCancellable &&
    CANCEL_ORDER_UI_STATUSES.has(currentStatus) &&
    !EXCHANGE_STATUSES.includes(currentStatus);
  const isExchangeable = data.isExchangeable !== false;
  const exchangeInProgress = isExchangeInProgress(data.exchange);
  const returnInProgress =
    isReturnInProgressStatus(currentStatus) ||
    (activeReturn &&
      !["returnRejected", "refundProcessed"].includes(activeReturn.status));
  const showExchangeButton =
    isExchangeable &&
    !exchangeInProgress &&
    !returnInProgress &&
    currentStatus === "DELIVERED";
  const showReturnButton =
    isNormalDeliveryType(deliveryType) &&
    !exchangeInProgress &&
    !returnInProgress &&
    currentStatus === "DELIVERED";
  actionGateRef.current = {
    cancel: showCancelOrderButton,
    exchange: showExchangeButton,
    return: showReturnButton,
  };
  const returnPickupTracking = getReturnPickupTracking(activeReturn);
  const returnCarrierRaw =
    activeReturn?.shadowfax?.returnPickup?.status ||
    data?.carrierTrackingLegs?.reverse?.status ||
    activeReturn?.returnPickup?.status ||
    null;

  const returnStepIndex = getCurrentReturnStepIndex({
    returnDocStatus: activeReturn?.status,
    itemStatus: currentStatus,
    carrierRawStatus: returnCarrierRaw,
    returnPickupStatus: activeReturn?.returnPickup?.status,
  });

  const showReturnStepper =
    (returnInProgress || activeReturn) &&
    currentStatus !== "CANCELLED" &&
    activeReturn?.status !== "returnRejected" &&
    returnStepIndex >= 0;

  const resolveReturnStepStatus = (history, _currentStatus, step) => {
    const stepIndex = RETURN_STEPPER.findIndex((s) => s.key === step.key);
    return getReturnStepStatus(history, returnStepIndex, step, stepIndex);
  };

  const showDeliveryStepper =
    isDeliveryStepperRelevant(currentStatus) && !showReturnStepper;
  const showExchangeStepper =
    currentStatus !== "CANCELLED" &&
    EXCHANGE_STATUSES.includes(currentStatus) &&
    currentStatus !== "EXCHANGE_REJECTED";

  // Delivery boy from API (returned for SHIPPED / OUT_FOR_DELIVERY or exchange pickup/delivery when driver assigned)
  const deliveryBoyName =
    data.deliveryBoy?.name ?? data.shipment?.deliveryAgentName ?? null;
  const deliveryBoyPhone =
    data.deliveryBoy?.phoneNumber ?? data.shipment?.deliveryAgentPhone ?? null;
  // Delivery partner visible only: (1) between Out for delivery -> Delivered, (2) between Exchange out for pickup -> Exchange picked, (3) between Exchange out for delivery -> Exchange delivered
  const deliveryStatusesShowDriver = [
    "OUT_FOR_DELIVERY",
    "EXCHANGE_OUT_FOR_PICKUP",
    "EXCHANGE_PICKED",
    "EXCHANGE_OUT_FOR_DELIVERY",
    "EXCHANGE_DELIVERED",
  ];
  const showDeliveryBoyContact =
    (deliveryBoyName || deliveryBoyPhone) &&
    deliveryStatusesShowDriver.includes(currentStatus);

  const orderType = data.orderType || "STANDARD";
  const exchangeMeta = data.exchangeMeta || null;
  const isExchangeReplacement = isExchangeReplacementOrder(data);
  const replacementOrderId =
    exchangeTracking?.replacementOrder?.orderId ||
    data.exchangeReplacementOrderId ||
    data.item?.exchangeReplacementOrderId ||
    latestExchange?.replacementOrderId ||
    null;
  const replacementItemId =
    exchangeTracking?.replacementOrder?.itemId ||
    latestExchange?.replacementItemId ||
    latestExchange?.replacedItem?.itemId ||
    null;

  const reverseLegTracking =
    mapCarrierTrackingSnapshot(data?.carrierTrackingLegs?.reverse) ||
    (returnPickupTracking
      ? {
          trackingNumber: returnPickupTracking.trackingNumber,
          trackingUrl: returnPickupTracking.trackingUrl,
          status:
            formatReturnCarrierStatus(
              activeReturn?.shadowfax?.returnPickup?.status ||
                data?.carrierTrackingLegs?.reverse?.status,
            ) ||
            getReturnDisplayStatus({
              returnDocStatus: activeReturn?.status,
              itemStatus: currentStatus,
              carrierRawStatus: returnCarrierRaw,
            }),
          provider: returnPickupTracking.provider,
          courier: getProviderLabel(returnPickupTracking.provider),
        }
      : null);

  const forwardLegTracking =
    normalizeApiCarrierTracking(data?.carrierTrackingLegs?.forward) ||
    normalizeApiCarrierTracking(data?.carrierTracking) ||
    normalCourierTracking;

  const trackingForHistory = forwardLegTracking || normalCourierTracking;

  const thirdPartyProvider = String(
    normalCourierTracking?.provider || "",
  ).toUpperCase();

  const statusPrimaryLabel = showReturnStepper
    ? getReturnDisplayStatus({
        returnDocStatus: activeReturn?.status,
        itemStatus: currentStatus,
        carrierRawStatus: returnCarrierRaw,
        returnPickupStatus: activeReturn?.returnPickup?.status,
      })
    : resolveTrackPagePrimaryStatus(
        currentStatus,
        trackingForHistory || normalCourierTracking,
      );
  let statusSecondaryLabel = null;
  if (inExchangeFlow && latestExchange?.status) {
    const docLabel = getExchangeDocStatusLabel(latestExchange.status);
    if (docLabel && docLabel !== statusPrimaryLabel) {
      statusSecondaryLabel = docLabel;
    }
  } else if (showReturnStepper && returnCarrierRaw) {
    const carrierLabel = formatReturnCarrierStatus(returnCarrierRaw);
    if (carrierLabel && carrierLabel !== statusPrimaryLabel) {
      statusSecondaryLabel = carrierLabel;
    }
  } else if (activeReturn?.status && !showReturnStepper) {
    const docLabel = getReturnDocStatusLabel(activeReturn.status);
    if (docLabel && docLabel !== statusPrimaryLabel) {
      statusSecondaryLabel = docLabel;
    }
  }

  const forwardShipmentTracking =
    forwardLegTracking && !inExchangeFlow && isNormalDelivery
      ? {
          ...forwardLegTracking,
          status: isSameStatusLabel(
            forwardLegTracking.status,
            statusPrimaryLabel,
          )
            ? null
            : forwardLegTracking.status,
        }
      : null;

  const useDetailHistory = statusHistory.length > 0;
  const showSummaryTracking =
    !inExchangeFlow && !forwardLegTracking && Boolean(displayTrackingId);
  const statusBadgeClass = "border-gray-900 bg-gray-900 text-white";

  return (
    <div className="min-h-screen bg-gray-100 pt-26 pb-12">
      <div className="px-4">
        {/* Header */}
        <div className="mb-6">
          <h1 className="text-2xl md:text-3xl font-bold text-black uppercase">
            HI {String(userName).toUpperCase()},
          </h1>
          <p className="text-gray-600 mt-1 text-sm">
            Order #{orderNo}
          </p>
        </div>

        {(orderType === "EXCHANGE" && exchangeMeta?.originalOrderId) ||
        (inExchangeFlow && replacementOrderId) ? (
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-4 mb-6">
            {orderType === "EXCHANGE" && exchangeMeta?.originalOrderId ? (
              <>
                <p className="text-sm font-semibold uppercase text-black">
                  Replacement order
                </p>
                {exchangeMeta.originalItemId ? (
                  <Link
                    to={getOrderTrackPath(
                      exchangeMeta.originalOrderId,
                      exchangeMeta.originalItemId,
                    )}
                    className="inline-block mt-2 text-xs font-semibold uppercase text-black hover:underline"
                  >
                    View original order
                  </Link>
                ) : (
                  <p className="text-xs text-gray-600 mt-2">
                    Original order: #{exchangeMeta.originalOrderId}
                  </p>
                )}
              </>
            ) : null}
            {inExchangeFlow && replacementOrderId ? (
              <>
                <p className="text-sm font-semibold uppercase text-black">
                  Replacement order #{replacementOrderId}
                </p>
                {replacementItemId ? (
                  <Link
                    to={getOrderTrackPath(replacementOrderId, replacementItemId)}
                    className="inline-block mt-2 text-xs font-semibold uppercase text-black hover:underline"
                  >
                    Track replacement delivery
                  </Link>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {/* Order item summary card */}
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">
          <div className="flex flex-col sm:flex-row gap-6">
            <div className="w-full max-w-[min(100%,20rem)] aspect-square mx-auto sm:mx-0 sm:max-w-none sm:w-56 sm:h-56 md:w-64 md:h-64 shrink-0 rounded-lg border border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden p-3 sm:p-4">
              {imageUrl ? (
                <img
                  src={imageUrl}
                  alt={name}
                  className="max-h-full max-w-full object-contain object-center"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400 text-sm">
                  No image
                </div>
              )}
            </div>
            <div className="min-w-0">
              {/* <p className="font-bold text-black uppercase">{brand}</p> */}
              <p className="text-gray-800 mt-1 normal-case">{name}</p>
              {getOfferBadgeText(item?.bindOffer) ? (
                <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-gray-800">
                  {getOfferBadgeText(item.bindOffer)}
                </p>
              ) : null}
              <BindOfferLineNote
                bindOffer={item?.bindOffer}
                className="normal-case tracking-normal"
              />
              {isExchangeReplacement ? <ReplacementOrderPriceMark compact /> : null}
              {showSummaryTracking && thirdPartyProvider &&
              ["SHIPROCKET", "DELHIVERY", "SHADOWFAX"].includes(thirdPartyProvider) ? (
                <p className="text-gray-600 text-sm mt-2">
                  Courier : <strong>{getProviderLabel(thirdPartyProvider)}</strong>
                </p>
              ) : showSummaryTracking && isExternalSelfShippingOrder && normalCourierTracking?.courier ? (
                <p className="text-gray-600 text-sm mt-2">
                  Courier : <strong>{normalCourierTracking.courier}</strong>
                </p>
              ) : null}
              {showSummaryTracking && displayTrackingId && (
                <p className="text-gray-600 text-sm mt-2">
                  AWB / Tracking ID :{" "}
                  <strong className="font-mono">{displayTrackingId}</strong>
                </p>
              )}
              {showSummaryTracking && normalCourierTracking?.trackingUrl ? (
                <div className="mt-3">
                  <SafeExternalLink
                    href={normalCourierTracking.trackingUrl}
                    className="inline-flex items-center justify-center rounded-sm bg-black px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-gray-800 transition-colors"
                  >
                    {getTrackButtonLabel(normalCourierTracking.provider)}
                  </SafeExternalLink>
                </div>
              ) : null}
              {data?.orderCreatedAt && (
                <p className="text-gray-600 text-sm mt-2">
                  Placed :{" "}
                  <strong>{formatOrderDateTime(data.orderCreatedAt)}</strong>
                </p>
              )}
              {!isExchangeReplacement ? (
                <p className="text-gray-600 text-sm mt-0.5">
                  Payment : <strong>{formatPaymentLine(data)}</strong>
                </p>
              ) : null}
              {data?.giftItem?.name || data?.giftItem?.image ? (
                <OrderGiftNote gift={data.giftItem} />
              ) : null}
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => {
                    const resolvedItemId = data.itemId ?? itemId;
                    let supportIssueType = "ORDER_ISSUE";
                    if (inExchangeFlow) {
                      supportIssueType = "EXCHANGE";
                    } else if (
                      ["SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"].includes(currentStatus)
                    ) {
                      supportIssueType = "DELIVERY";
                    }
                    openSupportChat({
                      // The backend matches the order by its number (ORD-…) and the line by itemId + sku.
                      orderId: data.orderId || orderId,
                      itemId: resolvedItemId,
                      sku: data?.sku || data?.item?.variant?.sku || data?.item?.sku || undefined,
                      orderCode: orderNo,
                      productName: name,
                      issueType: supportIssueType,
                      subject: `Help with order ${orderNo}`,
                      description: `I need help with "${name}" from order ${orderNo}. Current status: ${currentStatus.replaceAll("_", " ")}.`,
                    });
                  }}
                  className="inline-flex items-center gap-2 rounded-sm border border-black bg-black px-4 py-2.5 text-xs font-bold uppercase tracking-wider text-white transition hover:bg-gray-800"
                >
                  <svg
                    className="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
                    />
                  </svg>
                  Chat with us
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Invoice accordion: closed by default, click to open */}
        {data?.item && !isExchangeReplacement && (
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 mb-6 overflow-hidden">
            <button
              type="button"
              onClick={() => setInvoiceAccordionOpen((o) => !o)}
              className="w-full flex flex-wrap items-center justify-between gap-3 px-6 py-4 text-left hover:bg-gray-50 transition-colors"
            >
              <div className="flex items-center gap-2">
                <h2 className="font-bold text-black uppercase text-sm">
                  Invoice
                </h2>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 transition-transform duration-200 ${invoiceAccordionOpen ? "rotate-180" : ""}`}
                  aria-hidden
                />
              </div>
              <span className="text-sm font-semibold">
                      Rs. {(Number(data.item.finalPayable) ?? 0).toFixed(2)}
              </span>
            </button>
            {invoiceAccordionOpen && (
              <div className="px-6 pb-6 pt-0 border-t border-gray-200">
                <div className="flex flex-wrap items-center justify-between gap-4 mt-4 mb-4">
                  <span className="text-gray-600 text-sm">Details</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDownloadInvoice();
                    }}
                    disabled={invoiceDownloading}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-black hover:bg-gray-800 disabled:opacity-60 disabled:cursor-not-allowed uppercase"
                  >
                    {invoiceDownloading ? (
                      <>
                        <span className="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                        Downloading...
                      </>
                    ) : (
                      <>
                        <Download className="h-4 w-4 shrink-0" aria-hidden />
                        Download invoice
                      </>
                    )}
                  </button>
                </div>
                {invoiceError && (
                  <p className="text-sm text-red-600 mb-3">{invoiceError}</p>
                )}
                {data.item.invoiceLineId && (
                  <p className="text-gray-600 text-sm mb-4">
                    Invoice No. <strong>{data.item.invoiceLineId}</strong>
                  </p>
                )}
                <div className="border-t border-gray-200 pt-4 space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-600">Subtotal</span>
                    <span>
                      Rs.{" "}
                      {(
                        Number(data.item.itemSubtotal) ??
                        (Number(data.item.unitPrice) || 0) *
                          (Number(data.item.quantity) || 1)
                      ).toFixed(2)}
                    </span>
                  </div>
                  <BindOfferBillRows
                    bindOffers={data?.pricing?.bindOffers}
                    formatRsFn={(amount) =>
                      `- Rs.${Number(amount).toFixed(2)}`
                    }
                  />
                  {data.item.delivery?.charge != null &&
                    Number(data.item.delivery.charge) !== 0 && (
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">
                          Delivery ({data.item.delivery?.type || "Delivery"})
                        </span>
                        <span>
                          Rs.{" "}{Number(data.item.delivery.charge).toFixed(2)}
                        </span>
                      </div>
                    )}
                  {Array.isArray(data.item.charges) &&
                    data.item.charges.length > 0 &&
                    data.item.charges.map((ch, i) => (
                      <div key={i} className="flex justify-between text-sm">
                        <span className="text-gray-600">
                          {ch.key || ch.description || "Charge"}
                        </span>
                        <span>Rs.{(Number(ch.amount) || 0).toFixed(2)}</span>
                      </div>
                    ))}
                  {data.item.gst?.amount != null &&
                    Number(data.item.gst.amount) !== 0 && (
                      <div className="flex justify-between text-sm">
                        <span className="text-gray-600">
                          GST{" "}
                          {data.item.gst?.percent
                            ? `(${data.item.gst.percent}%)`
                            : ""}
                        </span>
                        <span>Rs.{Number(data.item.gst.amount).toFixed(2)}</span>
                      </div>
                    )}
                  {data.item.couponDiscount?.discountAmount != null &&
                    Number(data.item.couponDiscount.discountAmount) !== 0 && (
                      <div className="flex justify-between text-sm text-gray-800">
                        <span>
                          Coupon{" "}
                          {data.item.couponDiscount?.code
                            ? `(${data.item.couponDiscount.code})`
                            : ""}
                        </span>
                        <span>
                          - Rs.{" "}
                          {Number(
                            data.item.couponDiscount.discountAmount,
                          ).toFixed(2)}
                        </span>
                      </div>
                    )}
                  <div className="flex justify-between text-sm font-semibold pt-2 border-t border-gray-200">
                    <span>Total</span>
                    <span>
                      Rs.{" "}{(Number(data.item.finalPayable) ?? 0).toFixed(2)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Order status card */}
        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">
          <h2 className="font-bold text-black uppercase text-sm mb-4">
            Order status
          </h2>

          {statusPrimaryLabel ? (
            <OrderStatusBanner
              primaryLabel={statusPrimaryLabel}
              secondaryLabel={statusSecondaryLabel}
              badgeClass={statusBadgeClass}
            />
          ) : null}

          {!inExchangeFlow && isNormalDelivery && forwardShipmentTracking ? (
            <ShipmentTrackingCard
              monochrome
              tracking={forwardShipmentTracking}
              title="Shipment"
              highlighted
            />
          ) : null}

          {currentStatus === "CANCELLED" && (
            <div className="py-4 mb-6 rounded border border-gray-300 bg-gray-50 px-4">
              <p className="text-gray-900 font-semibold uppercase text-sm">
                Order cancelled
              </p>
            </div>
          )}

          {(returnInProgress || activeReturn) && currentStatus !== "CANCELLED" && (
            <div className="py-4 mb-6 rounded-lg border border-gray-200 bg-gray-50 px-4">
              {reverseLegTracking ? (
                <ShipmentTrackingCard
                  monochrome
                  compact
                  highlighted
                  legLabel="Return pickup"
                  tracking={reverseLegTracking}
                  title="Return pickup"
                />
              ) : returnPickupTracking?.trackingUrl ? (
                <p className="text-sm">
                  Return AWB:{" "}
                  <SafeExternalLink
                    href={returnPickupTracking.trackingUrl}
                    className="font-mono text-black underline"
                  >
                    {returnPickupTracking.trackingNumber}
                  </SafeExternalLink>
                </p>
              ) : null}
              {(activeReturn?.adminRemark || "").trim() ? (
                <p className="text-sm text-gray-600 mt-2">
                  {activeReturn.adminRemark.trim()}
                </p>
              ) : null}
            </div>
          )}

          {currentStatus === "EXCHANGE_REJECTED" && (
            <div className="py-4 mb-6 rounded border border-gray-300 bg-gray-50 px-4">
              <p className="text-gray-900 font-semibold uppercase text-sm">
                Exchange rejected
              </p>
              {(latestExchange?.adminRemark || "").trim() ? (
                <p className="text-sm text-gray-700 mt-2">
                  {latestExchange.adminRemark.trim()}
                </p>
              ) : null}
            </div>
          )}

          {inExchangeFlow && exchangeTracking && (
            <div className="py-4 mb-6 rounded-lg border border-gray-200 bg-gray-50 px-4">
              <div className="space-y-3">
                {exchangeTracking.returnOrder && (
                  <ShipmentTrackingCard
                    monochrome
                    compact
                    highlighted={primaryExchangeLeg === "return"}
                    legLabel="Return pickup"
                    tracking={exchangeTracking.returnOrder}
                    title="Return pickup"
                  />
                )}

                {exchangeTracking.forwardOrder ? (
                  <ShipmentTrackingCard
                    monochrome
                    compact
                    highlighted={primaryExchangeLeg === "forward"}
                    legLabel="Replacement"
                    tracking={exchangeTracking.forwardOrder}
                    title="Replacement delivery"
                  />
                ) : exchangeTracking.replacementOrder?.orderId ? (
                  <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
                    <p className="text-xs font-bold uppercase text-gray-900">
                      Replacement order #{exchangeTracking.replacementOrder.orderId}
                    </p>
                    {exchangeTracking.replacementOrder.itemId ? (
                      <Link
                        to={getOrderTrackPath(
                          exchangeTracking.replacementOrder.orderId,
                          exchangeTracking.replacementOrder.itemId,
                        )}
                        className="inline-flex mt-3 items-center justify-center rounded-sm bg-black px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-white hover:bg-gray-800 transition-colors"
                      >
                        Track replacement
                      </Link>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {showReturnStepper && !useDetailHistory && (
            <div className="mb-6 rounded-lg border border-gray-200 bg-gray-50 px-3 py-4 sm:px-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-gray-900 mb-3">
                Return timeline
              </p>
              <OrderStatusStepper
                steps={RETURN_STEPPER}
                currentStepIndex={returnStepIndex}
                statusHistory={statusHistory}
                currentStatus={currentStatus}
                resolveStepStatus={resolveReturnStepStatus}
              />
            </div>
          )}

          {showExchangeStepper && !useDetailHistory && (
            <OrderStatusStepper
              steps={EXCHANGE_STEPPER}
              currentStepIndex={getCurrentExchangeStepIndex(currentStatus)}
              statusHistory={statusHistory}
              currentStatus={currentStatus}
              resolveStepStatus={getExchangeStepStatus}
            />
          )}

          {showDeliveryStepper && !useDetailHistory && (
            <OrderStatusStepper
              steps={STEPPER}
              currentStepIndex={getCurrentStepIndex(currentStatus)}
              statusHistory={statusHistory}
              currentStatus={currentStatus}
              resolveStepStatus={getStepStatus}
            />
          )}

          {useDetailHistory ? (
            <OrderItemStatusHistory
              history={statusHistory}
              carrierTracking={trackingForHistory}
              itemStatus={currentStatus}
              carrierUpdatedAt={
                data?.orderUpdatedAt || data?.item?.shadowfax?.manifestedAt
              }
            />
          ) : null}

          {/* Contact delivery partner (delivery or exchange pickup/delivery when driver assigned) + Cancel + Exchange */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-gray-200">
            {showDeliveryBoyContact ? (
              <div>
                <p className="text-sm font-medium text-gray-800 mb-2">
                  {[
                    "EXCHANGE_PICKUP_SCHEDULED",
                    "EXCHANGE_OUT_FOR_PICKUP",
                    "EXCHANGE_PICKED",
                  ].includes(currentStatus)
                    ? "Assigned driver (pickup)"
                    : [
                          "EXCHANGE_SHIPPED",
                          "EXCHANGE_OUT_FOR_DELIVERY",
                          "EXCHANGE_DELIVERED",
                        ].includes(currentStatus)
                      ? "Assigned driver (exchange delivery)"
                      : "Contact delivery partner"}
                </p>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-gray-300 flex items-center justify-center text-gray-600 text-sm font-medium">
                    {(deliveryBoyName || "D").charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <p className="font-medium text-gray-900">
                      {deliveryBoyName || "Delivery partner"}
                    </p>
                    <p className="text-gray-600 text-sm">
                      {deliveryBoyPhone || "-"}
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div />
            )}
            <div className="flex items-center gap-3">
              {showCancelOrderButton && (
                <button
                  type="button"
                  onClick={openCancelModal}
                  className="bg-black text-white px-6 py-2.5 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors"
                >
                  Cancel order
                </button>
              )}
              {showExchangeButton && (
                <button
                  type="button"
                  onClick={openExchangeModal}
                  className="bg-black text-white px-6 py-2.5 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors"
                >
                  Exchange
                </button>
              )}
              {showReturnButton && (
                <button
                  type="button"
                  onClick={openReturnModal}
                  className="border border-black text-black px-6 py-2.5 text-xs font-semibold uppercase hover:bg-gray-100 transition-colors"
                >
                  Return
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Your review - show after delivery */}
        {currentStatus === "DELIVERED" && (
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 mb-6">
            <h2 className="font-bold text-black uppercase text-sm mb-3">
              Your review
            </h2>
            {reviewLoading ? (
              <p className="text-sm text-gray-500">Loading your review...</p>
            ) : review ? (
              <>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <div
                    className="flex items-center gap-0.5"
                    aria-label={`Rating ${review.rating} out of 5`}
                  >
                    {[1, 2, 3, 4, 5].map((star) => {
                      const ratingNum = Number(review.rating) || 0;
                      const filled = star <= ratingNum;
                      return (
                        <span
                          key={star}
                          className={`inline-flex ${filled ? "text-black" : "text-gray-200"}`}
                        >
                          <Star
                            className={`h-5 w-5 ${filled ? "fill-current" : ""}`}
                            aria-hidden
                          />
                        </span>
                      );
                    })}
                  </div>
                  <span className="text-xs text-gray-600">
                    {Number(review.rating) || 0} / 5
                  </span>
                </div>
                {review.description?.trim() ? (
                  <p className="text-sm text-gray-800 whitespace-pre-wrap mb-3">
                    {review.description.trim()}
                  </p>
                ) : (
                  <p className="text-sm text-gray-500 italic mb-3">
                    No written review.
                  </p>
                )}
                {(review.imageUrl ||
                  (Array.isArray(review.images) &&
                    review.images.length > 0)) && (
                  <div className="flex flex-wrap gap-2 mb-4">
                    {review.imageUrl && (
                      <img
                        src={review.imageUrl}
                        alt=""
                        className="w-28 h-28 sm:w-32 sm:h-32 object-contain rounded-lg border border-gray-200 bg-gray-50 p-1"
                      />
                    )}
                    {Array.isArray(review.images) &&
                      review.images.map((img, i) => {
                        const src = img?.url || img?.imageUrl;
                        if (!src) return null;
                        return (
                          <img
                            key={img?.imageKey || img?.key || i}
                            src={src}
                            alt=""
                            className="w-28 h-28 sm:w-32 sm:h-32 object-contain rounded-lg border border-gray-200 bg-gray-50 p-1"
                          />
                        );
                      })}
                  </div>
                )}
                <div className="flex flex-wrap gap-3 pt-3 border-t border-gray-200">
                  <button
                    type="button"
                    onClick={() => {
                      setReviewRating(Number(review.rating) || 5);
                      setReviewText(review.description || "");
                      setReviewImages([]);
                      setReviewError(null);
                      setReviewEditing(true);
                      setReviewModalOpen(true);
                    }}
                    className="bg-black text-white px-5 py-2 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors"
                  >
                    Edit review
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteReview}
                    disabled={reviewSubmitting}
                    className="bg-white text-red-600 border border-red-600 px-5 py-2 text-xs font-semibold uppercase hover:bg-red-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Delete review
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-gray-600">
                  You haven&apos;t reviewed this product yet.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setReviewRating(5);
                    setReviewText("");
                    setReviewImages([]);
                    setReviewError(null);
                    setReviewEditing(false);
                    setReviewModalOpen(true);
                  }}
                  className="bg-black text-white px-5 py-2.5 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors"
                >
                  Rate & review
                </button>
              </div>
            )}
          </div>
        )}

        {/* Booked items card - only when there are other items in the order */}
        {showBookedItemsSection && (
          <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
            <h2 className="font-bold text-black uppercase text-sm mb-4">
              BOOKED ITEMS
            </h2>
            <ul className="space-y-4">
              {otherBookedItemsForList.map((entry, idx) => {
                const it = entry.item || {};
                const img = it.variant?.imageUrl ?? "";
                const n = it.name || it.shortDescription || "-";
                const trackPath = getOrderTrackPath(orderId, entry.itemId, entry.sku);
                return (
                  <li key={`${entry.itemId}-${entry.sku || idx}`}>
                    <Link
                      to={trackPath}
                      className="flex gap-4 items-center rounded-lg border border-transparent p-2 -m-2 transition-colors hover:bg-gray-50 hover:border-gray-200"
                    >
                      <div className="w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-lg border border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden p-1.5">
                        {img ? (
                          <img
                            src={img}
                            alt={n}
                            className="max-h-full max-w-full object-contain object-center"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">
                            No image
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-gray-700 text-sm normal-case">{n}</p>
                      </div>
                      <span className="text-gray-400 shrink-0" aria-hidden>
                        <ArrowRight className="h-4 w-4" />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <div className="mt-8">
          <Link
            to={ROUTES.ORDERS}
            className="text-sm font-medium uppercase text-gray-700 hover:text-black hover:underline"
          >
            <ArrowLeft className="inline h-4 w-4 mr-1 align-text-bottom" aria-hidden />
            Back to orders
          </Link>
        </div>

        {/* Cancel flow: 3 modals */}
        {cancelStep > 0 && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={(e) => e.target === e.currentTarget && closeCancelModal()}
          >
            <div
              className="bg-white rounded-lg shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {cancelStep === 1 && (
                <>
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h3 className="font-bold text-black uppercase">Reason</h3>
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black"
                      aria-label="Close"
                      onClick={closeCancelModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="p-4">
                    <p className="font-semibold text-black uppercase text-sm mb-3">
                      Reason for cancel
                    </p>
                    <p className="text-xs text-gray-600 mb-3">
                      Select the item you want to cancel:
                    </p>
                    <ul className="space-y-2 mb-4">
                      {bookedItems
                        .filter(
                          (entry) =>
                            entry.itemId?.toString() ===
                            (data?.itemId ?? itemId)?.toString(),
                        )
                        .map((entry, idx) => {
                          const it = entry.item || {};
                          const label =
                            [
                              it.brandName || it.brand,
                              it.name || it.shortDescription,
                            ]
                              .filter(Boolean)
                              .join(" ") || "Item";
                          const idVal = entry.itemId?.toString?.() ?? idx;
                          const isSelected =
                            selectedCancelItemId?.toString?.() === idVal &&
                            (!entry.sku || !selectedCancelSku || entry.sku === selectedCancelSku);
                          return (
                            <li key={`${idVal}-${entry.sku || idx}`}>
                              <label className="flex items-center gap-3 cursor-pointer">
                                <input
                                  type="radio"
                                  name="cancelItem"
                                  checked={isSelected}
                                  onChange={() => {
                                    setSelectedCancelItemId(entry.itemId);
                                    setSelectedCancelSku(entry.sku ?? null);
                                  }}
                                  className="w-4 h-4 border-gray-300 text-black"
                                />
                                <span className="text-sm uppercase text-gray-800">
                                  {label}
                                </span>
                              </label>
                            </li>
                          );
                        })}
                    </ul>
                    <p className="text-xs text-gray-600 mb-2 mt-4">
                      Reason for cancellation:
                    </p>
                    <ul className="space-y-2">
                      {(cancelPolicy?.cancellationReasons?.length
                        ? cancelPolicy.cancellationReasons
                        : FALLBACK_CANCEL_REASONS
                      ).map((r) => {
                        const isSelected = cancelReason === r;
                        return (
                          <li key={r}>
                            <label className="flex items-center gap-3 cursor-pointer">
                              <input
                                type="radio"
                                name="cancelReason"
                                checked={isSelected}
                                onChange={() => setCancelReason(r)}
                                className="w-4 h-4 border-gray-300 text-black"
                              />
                              <span className="text-sm uppercase text-gray-800">
                                {r}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                  <div className="p-4 border-t border-gray-200">
                    <button
                      type="button"
                      onClick={cancelModalContinue}
                      className="w-full bg-black text-white py-3 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors"
                    >
                      Continue
                    </button>
                  </div>
                </>
              )}
              {cancelStep === 2 && (
                <>
                  <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
                    <h3 className="text-sm font-bold tracking-wider text-black uppercase">
                      Policies
                    </h3>
                    <button
                      type="button"
                      className="p-1.5 rounded text-gray-400 hover:text-black hover:bg-gray-100 transition-colors"
                      aria-label="Close"
                      onClick={closeCancelModal}
                    >
                      <span className="text-lg leading-none">Ã—</span>
                    </button>
                  </div>
                  <div className="px-5 py-5 space-y-5 max-h-[60vh] overflow-y-auto">
                    {cancelPolicy ? (
                      <>
                        {cancelPolicy.name?.trim() && (
                          <div>
                            <p className="text-[11px] font-bold tracking-wider text-black uppercase mb-1.5">
                              Policy name
                            </p>
                            <p className="text-sm font-normal text-gray-700">
                              {cancelPolicy.name.trim()}
                            </p>
                          </div>
                        )}
                        {(cancelPolicy.description?.trim() ?? "") && (
                          <div>
                            <p className="text-[11px] font-bold tracking-wider text-black uppercase mb-1.5">
                              Description
                            </p>
                            <p className="text-sm font-normal text-gray-600 leading-relaxed whitespace-pre-line">
                              {cancelPolicy.description.trim()}
                            </p>
                          </div>
                        )}
                        {cancelPolicy.cancellationReasons?.length > 0 && (
                          <div>
                            <p className="text-[11px] font-bold tracking-wider text-black uppercase mb-1.5">
                              Cancellation reasons
                            </p>
                            <p className="text-sm font-normal text-gray-600">
                              {cancelPolicy.cancellationReasons.join(", ")}
                            </p>
                          </div>
                        )}
                        {cancelPolicy.policies &&
                          typeof cancelPolicy.policies === "object" &&
                          Object.keys(cancelPolicy.policies).length > 0 && (
                            <div className="space-y-4">
                              <p className="text-[11px] font-bold tracking-wider text-black uppercase mb-1.5">
                                Policy rules
                              </p>
                              {Object.entries(cancelPolicy.policies).map(
                                ([key, value]) => (
                                  <div key={key}>
                                    <p className="text-[11px] font-semibold tracking-wider text-black uppercase mb-1">
                                      {key
                                        .replace(/([A-Z])/g, " $1")
                                        .replace(/^./, (s) => s.toUpperCase())}
                                    </p>
                                    <p className="text-sm font-normal text-gray-600 leading-relaxed">
                                      {Array.isArray(value)
                                        ? value.join(", ")
                                        : String(value ?? "")}
                                    </p>
                                  </div>
                                ),
                              )}
                            </div>
                          )}
                      </>
                    ) : (
                      <>
                        <div>
                          <p className="text-[11px] font-bold tracking-wider text-black uppercase mb-1.5">
                            Order cancellation
                          </p>
                          <p className="text-sm font-normal text-gray-600 leading-relaxed">
                            If you choose to cancel your order after it has been
                            booked, the cancellation will be processed as per
                            the store&apos;s cancellation policy.
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-bold tracking-wider text-black uppercase mb-1.5">
                            Refund method
                          </p>
                          <p className="text-sm font-normal text-gray-600 leading-relaxed">
                            Any amount paid online is refunded to your Khush
                            Wallet.
                          </p>
                        </div>
                      </>
                    )}
                    <label className="flex items-start gap-3 cursor-pointer pt-2">
                      <input
                        type="checkbox"
                        checked={policyAccepted}
                        onChange={(e) => setPolicyAccepted(e.target.checked)}
                        className="w-4 h-4 mt-0.5 rounded border-2 border-gray-300 text-blue-600 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0 shrink-0 accent-blue-600"
                      />
                      <span className="text-sm font-normal text-gray-700 leading-snug">
                        I accept the terms and conditions of the cancellation
                        and refund policy.
                      </span>
                    </label>
                  </div>
                  {cancelError && (
                    <p className="px-5 pb-1 text-red-600 text-sm">
                      {cancelError}
                    </p>
                  )}
                  <div className="px-5 py-4 border-t border-gray-200 bg-gray-50/50">
                    <button
                      type="button"
                      onClick={cancelModalContinue}
                      disabled={cancelSubmitting || !policyAccepted}
                      className="w-full bg-black text-white py-3.5 text-sm font-bold tracking-wider uppercase hover:bg-gray-800 active:bg-gray-900 transition-colors disabled:opacity-50 disabled:cursor-not-allowed rounded-sm"
                    >
                      {cancelSubmitting ? "Cancelling..." : "Continue"}
                    </button>
                  </div>
                </>
              )}
              {cancelStep === 3 && (
                <>
                  <div className="flex justify-end p-4">
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black"
                      aria-label="Close"
                      onClick={closeCancelModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="px-4 pb-6 pt-0 text-center">
                    <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-green-100 text-green-600 mb-4 relative">
                      <span className="text-2xl text-black" aria-hidden>
                        <Check className="h-8 w-8" strokeWidth={2.5} />
                      </span>
                    </div>
                    <h3 className="font-bold text-black uppercase text-lg mb-2">
                      Order cancelled successfully
                    </h3>
                    {isCodPayment(data) ? (
                      <p className="text-sm text-gray-600">
                        This order item has been cancelled.
                      </p>
                    ) : (
                      <>
                        <p className="text-sm text-gray-600">
                          The amount paid for this item will be credited to
                          your Khush Wallet.
                        </p>
                        <Link
                          to={ROUTES.WALLET}
                          className="mt-4 inline-block text-sm font-semibold uppercase text-black hover:underline"
                        >
                          View wallet
                        </Link>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Return flow */}
        {returnStep > 0 && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={(e) => e.target === e.currentTarget && closeReturnModal()}
          >
            <div
              className="bg-white rounded-lg shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {returnStep === 1 && (
                <>
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h3 className="font-bold text-black uppercase">Return</h3>
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black"
                      aria-label="Close"
                      onClick={closeReturnModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="p-4">
                    <p className="font-semibold text-black uppercase text-sm mb-3">
                      Reason for return
                    </p>
                    <ul className="space-y-2">
                      {returnReasonOptions.map((r) => (
                        <li key={r.key}>
                          <label className="flex items-start gap-3 cursor-pointer">
                            <input
                              type="radio"
                              name="returnReason"
                              checked={returnReasonKey === r.key}
                              onChange={() => setReturnReasonKey(r.key)}
                              className="mt-1 w-4 h-4 border-gray-300 text-black"
                            />
                            <span className="text-sm text-gray-800">
                              {r.label}
                              {r.requiresUnboxingVideo ? (
                                <span className="block text-xs text-gray-500 mt-0.5">
                                  Uncut unboxing video/images required for verification
                                </span>
                              ) : null}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="px-4 pb-4">
                    <button
                      type="button"
                      onClick={returnModalContinue}
                      className="w-full bg-black text-white py-3 text-sm font-bold uppercase hover:bg-gray-800"
                    >
                      Continue
                    </button>
                  </div>
                </>
              )}
              {returnStep === 2 && (
                <>
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h3 className="font-bold text-black uppercase">Details</h3>
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black"
                      aria-label="Close"
                      onClick={closeReturnModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="p-4 space-y-4">
                    <div>
                      <label className="block text-xs font-semibold uppercase text-gray-700 mb-1">
                        Description (optional)
                      </label>
                      <textarea
                        value={returnDescription}
                        onChange={(e) => setReturnDescription(e.target.value)}
                        rows={3}
                        className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                        placeholder="Tell us more about the issue"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-gray-700 mb-1">
                        Product evidence images * (3–5)
                      </label>
                      <p className="text-[10px] text-gray-500 mb-2">
                        Upload clear photos of the product for return verification.
                      </p>
                      <div className="grid grid-cols-2 gap-3 sm:gap-4 mb-3">
                        {[0, 1, 2, 3, 4].map((i) => (
                          <div
                            key={i}
                            className="aspect-square min-h-38 rounded-lg bg-gray-50 border border-gray-200 overflow-hidden flex items-center justify-center p-2"
                          >
                            {returnImages[i] ? (
                              <img
                                src={URL.createObjectURL(returnImages[i])}
                                alt=""
                                className="max-h-full max-w-full object-contain object-center"
                              />
                            ) : (
                              <span className="text-gray-400 text-sm">Photo {i + 1}</span>
                            )}
                          </div>
                        ))}
                      </div>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={(e) => {
                          const files = Array.from(e.target.files || []).slice(0, 5);
                          setReturnImages(files);
                        }}
                        className="block w-full text-sm text-gray-700 file:mr-3 file:py-2 file:px-3 file:border file:border-gray-300 file:rounded file:text-xs file:font-semibold file:uppercase file:bg-white file:text-black hover:file:bg-gray-50"
                      />
                      <p className="text-[10px] text-gray-500 mt-1">
                        Min 3, max 5 images. You have {returnImages.length} selected.
                      </p>
                    </div>
                    {selectedReturnReason?.requiresUnboxingVideo ? (
                      <div>
                        <label className="block text-xs font-semibold uppercase text-gray-700 mb-1">
                          Unboxing video *
                        </label>
                        <input
                          type="file"
                          accept="video/*"
                          onChange={(e) =>
                            setReturnVideoFile(e.target.files?.[0] || null)
                          }
                          className="block w-full text-sm text-gray-700"
                        />
                      </div>
                    ) : null}
                    {returnPolicy ? (
                      <div className="rounded border border-gray-200 bg-gray-50 p-3 text-xs text-gray-600 space-y-2">
                        {returnPolicy.description?.trim() ? (
                          <p>{returnPolicy.description.trim()}</p>
                        ) : null}
                        <p>
                          Returns must be raised within{" "}
                          {returnPolicy.maxReturnTimeInDays || 4} days of delivery.
                          Refunds are processed to your Khush wallet after quality
                          check.
                        </p>
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={returnPolicyAccepted}
                            onChange={(e) =>
                              setReturnPolicyAccepted(e.target.checked)
                            }
                            className="mt-0.5"
                          />
                          <span>I accept the return policy terms</span>
                        </label>
                      </div>
                    ) : (
                      <label className="flex items-start gap-2 cursor-pointer text-sm">
                        <input
                          type="checkbox"
                          checked={returnPolicyAccepted}
                          onChange={(e) =>
                            setReturnPolicyAccepted(e.target.checked)
                          }
                          className="mt-0.5"
                        />
                        <span>I accept the return policy terms</span>
                      </label>
                    )}
                    {returnError ? (
                      <p className="text-sm text-red-600">{returnError}</p>
                    ) : null}
                  </div>
                  <div className="px-4 pb-4 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setReturnStep(1)}
                      className="flex-1 border border-gray-300 py-3 text-sm font-semibold uppercase"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={returnModalContinue}
                      disabled={
                        returnSubmitting ||
                        !returnPolicyAccepted ||
                        returnImages.length < 3
                      }
                      className="flex-1 bg-black text-white py-3 text-sm font-bold uppercase hover:bg-gray-800 disabled:opacity-50"
                    >
                      {returnSubmitting ? "Submitting..." : "Submit return"}
                    </button>
                  </div>
                </>
              )}
              {returnStep === 3 && (
                <>
                  <div className="flex justify-end p-4">
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black"
                      aria-label="Close"
                      onClick={closeReturnModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="px-4 pb-6 pt-0 text-center">
                    <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-green-100 text-green-600 mb-4">
                      <span className="text-2xl text-black" aria-hidden>
                        <Check className="h-8 w-8" strokeWidth={2.5} />
                      </span>
                    </div>
                    <h3 className="font-bold text-black uppercase text-lg mb-2">
                      Return request submitted
                    </h3>
                    <p className="text-sm text-gray-600">
                      We will review your request and arrange pickup. Refund will
                      be credited to your wallet after quality check.
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Exchange flow: 3 modals */}
        {exchangeStep > 0 && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={(e) =>
              e.target === e.currentTarget && closeExchangeModal()
            }
          >
            <div
              className="bg-white rounded-lg shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {exchangeStep === 1 &&
                (() => {
                  const currentItemQuantity = Math.max(
                    1,
                    Number(data?.item?.quantity) || 1,
                  );
                  const quantityOptions =
                    getExchangeQuantityOptions(currentItemQuantity);
                  const clampedQuantity = Math.min(
                    exchangeQuantity,
                    currentItemQuantity,
                  );
                  const maxDays = exchangePolicy?.maxExchangeTimeInDays ?? 4;
                  const maxLimit = exchangePolicy?.maxExchangeLimit ?? 1;
                  return (
                    <>
                      <div className="flex items-center justify-between p-4 border-b border-gray-200">
                        <h3 className="font-bold text-black uppercase text-sm">
                          Select the quantity to be exchanged
                        </h3>
                        <button
                          type="button"
                          className="p-1 text-gray-500 hover:text-black text-lg"
                          aria-label="Close"
                          onClick={closeExchangeModal}
                        >
                          <X className="h-5 w-5" aria-hidden />
                        </button>
                      </div>
                      <div className="p-4 space-y-4">
                        <p className="text-xs text-gray-600 mb-2">
                          Current order quantity: {currentItemQuantity}
                        </p>
                        <div className="relative">
                          <select
                            value={clampedQuantity}
                            onChange={(e) =>
                              setExchangeQuantity(Number(e.target.value))
                            }
                            className="w-full appearance-none bg-gray-100 border-0 rounded-lg px-4 py-3 pr-10 text-sm font-semibold uppercase text-gray-800"
                          >
                            {quantityOptions.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-gray-500">
                            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
                          </span>
                        </div>
                        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-1.5">
                          <p className="text-[11px] font-bold tracking-wider text-black uppercase">
                            Exchange policy
                          </p>
                          <p className="text-sm text-gray-600">
                            You can request an exchange within{" "}
                            <strong>
                              {maxDays} day{maxDays !== 1 ? "s" : ""}
                            </strong>{" "}
                            of delivery.
                          </p>
                          <p className="text-sm text-gray-600">
                            Maximum{" "}
                            <strong>
                              {maxLimit} exchange{maxLimit !== 1 ? "s" : ""}
                            </strong>{" "}
                            per order.
                          </p>
                        </div>
                        <label className="flex items-start gap-3 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={exchangePolicyAccepted}
                            onChange={(e) =>
                              setExchangePolicyAccepted(e.target.checked)
                            }
                            className="w-4 h-4 mt-0.5 rounded border-2 border-gray-300 text-blue-600 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0 shrink-0 accent-blue-600"
                          />
                          <span className="text-sm text-gray-700">
                            I accept the terms and conditions of the exchange
                            policy.
                          </span>
                        </label>
                      </div>
                      <div className="p-4 border-t border-gray-200">
                        <button
                          type="button"
                          onClick={exchangeModalContinue}
                          disabled={!exchangePolicyAccepted}
                          className="w-full bg-black text-white py-3 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Continue
                        </button>
                      </div>
                    </>
                  );
                })()}
              {exchangeStep === 2 && (
                <>
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <div>
                      <h3 className="font-bold text-black uppercase">
                        Reason for exchange
                      </h3>
                      <p className="font-semibold text-black uppercase text-xs mt-0.5">
                        Why do you want to exchange this item?
                      </p>
                    </div>
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black text-lg"
                      aria-label="Close"
                      onClick={closeExchangeModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="p-4">
                    <ul className="space-y-2">
                      {(exchangePolicy?.exchangeReasons?.length
                        ? exchangePolicy.exchangeReasons
                        : FALLBACK_EXCHANGE_REASONS
                      ).map((reason) => (
                        <li key={reason}>
                          <label className="flex items-center gap-3 cursor-pointer">
                            <input
                              type="radio"
                              name="exchangeReason"
                              checked={exchangeReason === reason}
                              onChange={() => setExchangeReason(reason)}
                              className="w-4 h-4 border-gray-300 text-black"
                            />
                            <span className="text-sm text-gray-800">
                              {reason}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="p-4 border-t border-gray-200">
                    <button
                      type="button"
                      onClick={exchangeModalContinue}
                      className="w-full bg-black text-white py-3 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors"
                    >
                      Continue
                    </button>
                  </div>
                </>
              )}
              {exchangeStep === 3 && (
                <>
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h3 className="font-bold text-black uppercase">
                      Desired size & color
                    </h3>
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black text-lg"
                      aria-label="Close"
                      onClick={closeExchangeModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="p-4">
                    {exchangeItemLoading ? (
                      <p className="text-sm text-gray-500">Loading options...</p>
                    ) : !exchangeItemDetails?.variants?.length ? (
                      <p className="text-sm text-gray-500">
                        No size/color options for this item.
                      </p>
                    ) : (
                      <>
                        <p className="text-xs font-semibold text-black uppercase mb-2">
                          Select color
                        </p>
                        <div className="flex flex-wrap gap-3 mb-4">
                          {exchangeItemDetails.variants.map((v) => {
                            const colorName = v.color?.name ?? "";
                            const isSelected =
                              exchangeDesiredColor === colorName;
                            const imgUrl =
                              v.images?.[0]?.url ??
                              (v.images && v.images[0] && v.images[0].url);
                            const hasInStockSize = (v.sizes || []).some((s) => {
                              const qty = Number(
                                s.availableQuantity ?? s.stock ?? 0,
                              );
                              return (
                                s.inStock === true ||
                                (s.inStock !== false && qty > 0)
                              );
                            });
                            return (
                              <button
                                key={colorName}
                                type="button"
                                onClick={() => {
                                  if (!hasInStockSize) return;
                                  setExchangeDesiredColor(colorName);
                                  // Clear size so user explicitly picks one, even after color change
                                  setExchangeDesiredSize("");
                                }}
                                disabled={!hasInStockSize}
                                className={`flex flex-col items-center rounded-lg border-2 p-1 transition-colors ${
                                  isSelected
                                    ? "border-black"
                                    : hasInStockSize
                                      ? "border-gray-200 hover:border-gray-400"
                                      : "border-gray-100 opacity-60 cursor-not-allowed"
                                }`}
                              >
                                <div className="w-32 h-32 sm:w-36 sm:h-36 rounded-lg border border-gray-200 bg-gray-50 shrink-0 flex items-center justify-center overflow-hidden p-1.5">
                                  {imgUrl ? (
                                    <img
                                      src={imgUrl}
                                      alt={colorName}
                                      className="max-h-full max-w-full object-contain object-center"
                                    />
                                  ) : (
                                    <div
                                      className="w-full h-full min-h-20"
                                      style={{
                                        backgroundColor:
                                          v.color?.hex || "#e5e7eb",
                                      }}
                                      title={colorName}
                                    />
                                  )}
                                </div>
                                <span className="text-[10px] font-medium uppercase mt-1 text-gray-800">
                                  {colorName}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-xs font-semibold text-black uppercase mb-2">
                          Select size
                        </p>
                        {(() => {
                          const rawSizes =
                            exchangeItemDetails.variants.find(
                              (v) => v.color?.name === exchangeDesiredColor,
                            )?.sizes ?? [];
                          const sizesWithStock = rawSizes.map((s) => {
                            const qty = Number(
                              s.availableQuantity ?? s.stock ?? 0,
                            );
                            const inStock =
                              s.inStock === true ||
                              (s.inStock !== false && qty > 0);
                            return { ...s, inStock };
                          });
                          const anyInStock = sizesWithStock.some(
                            (s) => s.inStock,
                          );
                          return (
                            <div className="flex flex-wrap gap-2">
                              {sizesWithStock.map((s) => {
                                const sizeVal = s.size ?? "";
                                const isSelected =
                                  exchangeDesiredSize === sizeVal;
                                const disabled = !s.inStock;
                                return (
                                  <button
                                    key={s.sku ?? sizeVal}
                                    type="button"
                                    onClick={() => {
                                      if (disabled) return;
                                      setExchangeDesiredSize(sizeVal);
                                    }}
                                    disabled={disabled}
                                    className={`px-4 py-2 rounded border text-xs font-semibold uppercase ${
                                      isSelected
                                        ? "border-black bg-black text-white"
                                        : disabled
                                          ? "border-gray-200 text-gray-400 cursor-not-allowed"
                                          : "border-gray-300 text-gray-800 hover:border-gray-500"
                                    }`}
                                  >
                                    {sizeVal}
                                    {disabled && anyInStock && (
                                      <span className="ml-1 text-[9px] uppercase tracking-wide"></span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })()}
                      </>
                    )}
                  </div>
                  {exchangeError && (
                    <p className="px-4 text-red-600 text-sm">{exchangeError}</p>
                  )}
                  <div className="p-4 border-t border-gray-200">
                    <button
                      type="button"
                      onClick={exchangeModalContinue}
                      disabled={
                        exchangeItemLoading ||
                        !exchangeItemDetails?.variants?.length ||
                        !exchangeDesiredColor.trim() ||
                        !exchangeDesiredSize.trim()
                      }
                      className="w-full bg-black text-white py-3 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      Continue
                    </button>
                  </div>
                </>
              )}
              {exchangeStep === 4 && (
                <>
                  <div className="flex items-center justify-between p-4 border-b border-gray-200">
                    <h3 className="font-bold text-black uppercase">
                      Upload photo
                    </h3>
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black text-lg"
                      aria-label="Close"
                      onClick={closeExchangeModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-gray-600 mb-3">
                      Upload 3 photos of the item. Add them one by one, or select
                      several at once.
                    </p>
                    <div className="grid grid-cols-3 gap-3 mb-3">
                      {Array.from({ length: EXCHANGE_IMAGE_MAX }).map((_, i) => (
                        <div
                          key={i}
                          className="relative aspect-square min-h-24 rounded-lg bg-gray-50 border border-gray-200 overflow-hidden"
                        >
                          {exchangeImages[i] ? (
                            <>
                              <img
                                src={URL.createObjectURL(exchangeImages[i])}
                                alt=""
                                className="h-full w-full object-contain object-center p-1"
                              />
                              <button
                                type="button"
                                aria-label={`Remove photo ${i + 1}`}
                                onClick={() => removeExchangeImageAt(i)}
                                className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => exchangeImageInputRef.current?.click()}
                              className="flex h-full w-full flex-col items-center justify-center gap-1 text-gray-400 hover:bg-gray-100"
                            >
                              <Plus className="h-6 w-6" aria-hidden />
                              <span className="text-[10px] font-medium uppercase">
                                Add
                              </span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    <input
                      ref={exchangeImageInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        addExchangeImageFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => exchangeImageInputRef.current?.click()}
                      disabled={exchangeImages.length >= EXCHANGE_IMAGE_MAX}
                      className="flex w-full items-center justify-center gap-2 border border-gray-300 py-2.5 text-xs font-semibold uppercase text-black hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ImagePlus className="h-4 w-4" aria-hidden />
                      {exchangeImages.length >= EXCHANGE_IMAGE_MAX
                        ? "3 photos added"
                        : "Add photos"}
                    </button>
                    <p className="text-[10px] text-gray-500 mt-2">
                      {exchangeImages.length} of {EXCHANGE_IMAGE_MAX} selected.
                      You can pick one file at a time or several together.
                    </p>
                  </div>
                  {exchangeError && (
                    <p className="px-4 text-red-600 text-sm">{exchangeError}</p>
                  )}
                  <div className="p-4 border-t border-gray-200">
                    <button
                      type="button"
                      onClick={exchangeModalContinue}
                      disabled={
                        exchangeSubmitting ||
                        exchangeImages.length < EXCHANGE_IMAGE_MIN
                      }
                      className="w-full bg-black text-white py-3 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {exchangeSubmitting ? "Submitting..." : "Exchange order"}
                    </button>
                  </div>
                </>
              )}
              {exchangeStep === 5 && (
                <>
                  <div className="flex justify-end p-4">
                    <button
                      type="button"
                      className="p-1 text-gray-500 hover:text-black"
                      aria-label="Close"
                      onClick={closeExchangeModal}
                    >
                      <X className="h-5 w-5" aria-hidden />
                    </button>
                  </div>
                  <div className="px-4 pb-6 pt-0 text-center">
                    <div className="inline-flex items-center justify-center w-14 h-14 rounded-full bg-green-100 text-green-600 mb-4">
                      <span className="text-2xl text-black" aria-hidden>
                        <Check className="h-8 w-8" strokeWidth={2.5} />
                      </span>
                    </div>
                    <h3 className="font-bold text-black uppercase text-lg mb-2">
                      Exchange request submitted
                    </h3>
                    <p className="text-sm text-gray-600">
                      Your exchange request has been received. We will process
                      it shortly.
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Review modal */}
        {reviewModalOpen && currentStatus === "DELIVERED" && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={(e) =>
              e.target === e.currentTarget && setReviewModalOpen(false)
            }
          >
            <div
              className="bg-white rounded-lg shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200">
                <div>
                  <h3 className="font-bold text-black uppercase text-sm">
                    Rate & review
                  </h3>
                  <p className="text-xs text-gray-600 mt-0.5">
                    Share your experience with this product.
                  </p>
                </div>
                <button
                  type="button"
                  className="p-1 text-gray-500 hover:text-black text-lg"
                  aria-label="Close"
                  onClick={() => setReviewModalOpen(false)}
                >
                  <X className="h-5 w-5" aria-hidden />
                </button>
              </div>

              <div className="px-4 py-4">
                {reviewLoading ? (
                  <p className="text-sm text-gray-500">Loading your review...</p>
                ) : (
                  <>
                    <div className="mb-4">
                      <p className="text-xs font-semibold uppercase text-gray-700 mb-1">
                        Your rating
                      </p>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => setReviewRating(star)}
                            className="p-0.5"
                            aria-label={`Rate ${star} star${star > 1 ? "s" : ""}`}
                          >
                            <Star
                              className={`h-6 w-6 ${
                                star <= reviewRating
                                  ? "fill-current text-black"
                                  : "text-gray-300"
                              }`}
                              aria-hidden
                            />
                          </button>
                        ))}
                        <span className="ml-2 text-xs text-gray-600">
                          {reviewRating} / 5
                        </span>
                      </div>
                    </div>

                    <form
                      onSubmit={(e) => {
                        handleSubmitReview(e);
                      }}
                      className="space-y-3"
                    >
                      <div>
                        <label className="block text-xs font-semibold uppercase text-gray-700 mb-1">
                          Your review (optional)
                        </label>
                        <textarea
                          value={reviewText}
                          onChange={(e) => setReviewText(e.target.value)}
                          rows={3}
                          placeholder="Tell us about fit, quality, and your overall experience."
                          className="w-full border border-gray-300 rounded px-3 py-2 text-sm resize-none focus:outline-none focus:ring-1 focus:ring-black"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold uppercase text-gray-700 mb-1">
                          Add photos (optional)
                        </label>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={(e) => {
                            const files = Array.from(
                              e.target.files || [],
                            ).slice(0, 5);
                            setReviewImages(files);
                          }}
                          className="block w-full text-xs text-gray-600 file:mr-3 file:py-2 file:px-3 file:border file:border-gray-300 file:rounded file:text-[11px] file:font-semibold file:uppercase file:bg-white file:text-black hover:file:bg-gray-50"
                        />
                        {reviewImages.length > 0 && (
                          <p className="mt-1 text-[10px] text-gray-500">
                            {reviewImages.length} image
                            {reviewImages.length > 1 ? "s" : ""} selected (max
                            5).
                          </p>
                        )}
                      </div>

                      {reviewError && (
                        <p className="text-sm text-red-600">{reviewError}</p>
                      )}

                      <div className="flex items-center justify-between gap-3 pt-2">
                        {review ? (
                          <button
                            type="button"
                            onClick={handleDeleteReview}
                            disabled={reviewSubmitting}
                            className="text-xs font-semibold uppercase text-red-600 hover:underline disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            Delete review
                          </button>
                        ) : (
                          <span className="text-[11px] text-gray-500">
                            You can update or delete this review later.
                          </span>
                        )}

                        <button
                          type="submit"
                          disabled={reviewSubmitting}
                          className="bg-black text-white px-5 py-2.5 text-xs font-semibold uppercase hover:bg-gray-800 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          {reviewSubmitting
                            ? review
                              ? "Saving..."
                              : "Posting..."
                            : review
                              ? "Save changes"
                              : "Post review"}
                        </button>
                      </div>
                    </form>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
