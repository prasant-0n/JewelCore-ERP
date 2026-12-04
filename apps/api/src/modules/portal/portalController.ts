import type { Request, Response, NextFunction } from "express";
import {
  createConciergeAppointment,
  listConciergeAppointmentsByCustomer,
  getVipCustomerProfileFromDb,
  getLiveAu24kSpotRateFromDb,
  listVipVaultHoldingsFromDb,
} from "@jewelcore/database";
import { BadRequestError, NotFoundError } from "@jewelcore/shared";

const DEFAULT_ORG_ID = "0192e300-0000-7000-8000-000000000001";

/**
 * Retrieves the comprehensive VIP Client Portfolio and live mark-to-market valuation from PostgreSQL.
 */
export async function getVipPortfolioHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawCustomerId = req.params.customerId;
    const customerId = Array.isArray(rawCustomerId)
      ? rawCustomerId[0]
      : rawCustomerId;

    if (!customerId) {
      throw new BadRequestError(
        "Customer ID parameter is required",
        "ERR_MISSING_CUSTOMER_ID",
      );
    }

    const orgId =
      req.user?.orgId ?? req.storeContext?.organizationId ?? DEFAULT_ORG_ID;

    const customer = await getVipCustomerProfileFromDb(orgId, customerId);
    if (!customer) {
      throw new NotFoundError("VIP Customer", customerId);
    }

    const [basePieces, liveSpotAu24kPerGram] = await Promise.all([
      listVipVaultHoldingsFromDb(orgId, customer.id),
      getLiveAu24kSpotRateFromDb(orgId),
    ]);

    let totalAcquisitionCostInr = 0;
    let currentReplacementValuationInr = 0;
    let fineGoldWeightGrams = 0;
    let totalDiamondCarats = 0;

    const enrichedPieces = basePieces.map((p) => {
      totalAcquisitionCostInr += p.originalPriceInr;
      const currentValuation = Math.round(
        p.originalPriceInr * p.appreciationFactor,
      );
      currentReplacementValuationInr += currentValuation;
      fineGoldWeightGrams += p.netGoldGrams;
      totalDiamondCarats += p.diamondCarat;

      const unrealizedGainInr = currentValuation - p.originalPriceInr;
      const gainPercentage =
        p.originalPriceInr > 0
          ? Number(
              ((unrealizedGainInr / p.originalPriceInr) * 100).toFixed(1),
            )
          : 0;

      return {
        id: p.id,
        serialNumber: p.serialNumber,
        itemName: p.itemName,
        category: p.category,
        metalPurity: p.metalPurity,
        grossWeightGrams: p.grossWeightGrams,
        netGoldGrams: p.netGoldGrams,
        diamondCarat: p.diamondCarat,
        diamondSpecs: p.diamondSpecs,
        hallmarkId: p.hallmarkId,
        epcTag: p.epcTag,
        acquisitionDate: p.acquisitionDate,
        originalPriceInr: p.originalPriceInr,
        appreciationFactor: p.appreciationFactor,
        merkleRootHash: p.merkleRootHash,
        currentValuationInr: currentValuation,
        unrealizedGainInr,
        gainPercentage,
        certificatePdfUrl: `/api/v1/certificates/piece/${encodeURIComponent(p.serialNumber)}/pdf`,
        complianceAuditLedgerUrl: `/api/v1/certificates/compliance-dossier/pdf`,
      };
    });

    const totalAppreciationInr =
      currentReplacementValuationInr - totalAcquisitionCostInr;
    const appreciationPercentage =
      totalAcquisitionCostInr > 0
        ? Number(
            ((totalAppreciationInr / totalAcquisitionCostInr) * 100).toFixed(1),
          )
        : 0;
    const insuredReplacementValueInr = Math.round(
      currentReplacementValuationInr * 1.1,
    );

    res.status(200).json({
      success: true,
      data: {
        customer: {
          id: customer.id,
          code: customer.customerCode,
          name: `${customer.firstName} ${customer.lastName}`,
          email: customer.email,
          phone: customer.phone,
          vipTier: customer.vipTier,
          assignedRelationshipManager: customer.assignedRelationshipManager,
          pmlaVerified: Boolean(customer.taxIdentifier),
          panNumber: customer.taxIdentifier,
        },
        portfolioMetrics: {
          totalPiecesCount: enrichedPieces.length,
          totalAcquisitionCostInr,
          currentReplacementValuationInr,
          totalAppreciationInr,
          appreciationPercentage,
          fineGoldWeightGrams: Number(fineGoldWeightGrams.toFixed(3)),
          totalDiamondCarats: Number(totalDiamondCarats.toFixed(2)),
          insuredReplacementValueInr,
          liveSpotAu24kPerGram,
        },
        holdings: enrichedPieces,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Books a private concierge appointment for aftercare, cleaning, or private salon viewing.
 */
export async function bookConciergeAppointmentHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const {
      customerId,
      serviceType,
      appointmentDate,
      salonLocation,
      notes,
      inventoryItemId,
      assignedManagerName,
    } = req.body;

    if (!customerId || !serviceType || !appointmentDate || !salonLocation) {
      throw new BadRequestError(
        "Missing required appointment fields: customerId, serviceType, appointmentDate, salonLocation",
        "ERR_INVALID_APPOINTMENT_DATA",
      );
    }

    const orgId =
      req.user?.orgId ?? req.storeContext?.organizationId ?? DEFAULT_ORG_ID;

    const appointment = await createConciergeAppointment({
      organizationId: orgId,
      customerId,
      serviceType,
      appointmentDate: new Date(appointmentDate),
      salonLocation,
      notes: notes || null,
      inventoryItemId: inventoryItemId || null,
      assignedManagerName:
        assignedManagerName || "Rachel R., Senior Private Client Director",
    });

    res.status(201).json({
      success: true,
      data: appointment,
      message:
        "Concierge appointment confirmed and booked in VIP Salon Calendar",
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Lists concierge appointments scheduled for a customer.
 */
export async function listCustomerAppointmentsHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawCustomerId = req.params.customerId;
    const customerId = Array.isArray(rawCustomerId)
      ? rawCustomerId[0]
      : rawCustomerId;

    if (!customerId) {
      throw new BadRequestError(
        "Customer ID parameter is required",
        "ERR_MISSING_CUSTOMER_ID",
      );
    }

    const appointments = await listConciergeAppointmentsByCustomer(customerId);

    res.status(200).json({
      success: true,
      data: appointments,
    });
  } catch (err) {
    next(err);
  }
}
