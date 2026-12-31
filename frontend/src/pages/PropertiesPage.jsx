import React, { useState, useEffect } from 'react';
import {
  Building2,
  Plus,
  Search,
  MapPin,
  Landmark,
  ShieldAlert,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Percent,
  X,
  Loader2,
  Edit3,
  Calendar,
  DollarSign,
  Receipt,
  TrendingUp,
  Home,
  ArrowLeft,
  User,
  Mail,
  Phone,
  RefreshCw,
  Clock,
  CheckCircle2,
  AlertTriangle,
  FileText,
  CreditCard,
  Upload,
  Layers,
  Eye,
  DoorOpen,
  Store,
  ExternalLink,
} from 'lucide-react';
import { formatGBP, formatUKDate, formatValue } from '../utils/formatters.js';
import { propertiesAPI, getApiCache } from '../services/api.js';
import PropertyAppliancesSection from '../components/PropertyAppliancesSection.jsx';
import PropertyComplianceSection from '../components/PropertyComplianceSection.jsx';
import PropertyChargesSection from '../components/PropertyChargesSection.jsx';
import { ModalPortal } from '../components/ModalPortal.jsx';
import {
  LeaseholdRecordForm,
  createEmptyLeaseholdRecord,
  normalizeLeaseholdRecord,
  buildLeaseholdPayload,
} from '../components/LeaseholdRecordForm.jsx';

function formatUnitTypeLabel(type, name = '') {
  if (type === 'RETAIL_SHOP' || name?.toLowerCase().includes('shop')) return 'Shop';
  if (type === 'FLAT' || name?.toLowerCase().includes('flat') || name?.toLowerCase().includes('apartment')) return 'Flat';
  if (type === 'STUDIO' || name?.toLowerCase().includes('studio')) return 'Studio';
  return 'Unit';
}

function getUnitTypesSummary(units = []) {
  const types = Array.from(new Set(units.map((u) => formatUnitTypeLabel(u.unitType, u.unitName))));
  return types.join(', ');
}

// ── Unit Detail Modal ───────────────────────────────────────
function UnitDetailModal({ unit, parentProperty, selectedCompany, onClose }) {
  if (!unit) return null;
  const isShop = unit.unitType === 'RETAIL_SHOP' || unit.unitName?.toLowerCase().includes('shop');
  const UnitIcon = isShop ? Store : Home;
  const monthlyRent = unit.contractualRent || unit.targetRent || 0;
  const annualRent = monthlyRent * 12;
  const compSlug = selectedCompany?.slug || 'old-street';

  return (
    <ModalPortal isOpen={Boolean(unit)} onClose={onClose} zIndex="z-[9999]">
      <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md overflow-y-auto">
        <div
          className="relative w-full max-w-xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 space-y-5 text-slate-100 my-8 max-h-[90vh] overflow-y-auto"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-800">
            <div className="flex items-start gap-3">
              <div className={`p-2.5 rounded-xl ${isShop ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20' : 'bg-indigo-500/10 text-indigo-400 border border-indigo-500/20'}`}>
                <UnitIcon className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <span>{unit.unitName}</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>Part of {unit.parentPropertyName || parentProperty?.name || 'Property'}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Badges */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-xs font-bold px-2.5 py-1 rounded-md border ${
              isShop
                ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30'
            }`}>
              {isShop ? 'Shop' : 'Flat'}
            </span>
            <span className={`text-xs font-bold px-2.5 py-1 rounded-md border ${
              unit.status === 'OCCUPIED'
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}>
              {unit.status || 'AVAILABLE'}
            </span>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-slate-800 text-slate-300 border border-slate-700">
              Floor: {unit.floor || 'Ground'}
            </span>
            {unit.floorAreaSqFt > 0 && (
              <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-slate-800 text-slate-300 border border-slate-700">
                {unit.floorAreaSqFt} sq ft
              </span>
            )}
          </div>

          {/* Financials Box */}
          <div className="bg-slate-950/80 border border-slate-800/80 rounded-xl p-4 grid grid-cols-2 gap-4">
            <div>
              <span className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold block">
                Contractual Rent
              </span>
              <div className="text-xl font-extrabold text-emerald-400 tabular-nums mt-1">
                {formatGBP(monthlyRent)}
                <span className="text-xs font-normal text-slate-400"> / mo</span>
              </div>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold block">
                Annual Equivalent
              </span>
              <div className="text-xl font-extrabold text-white tabular-nums mt-1">
                {formatGBP(annualRent)}
                <span className="text-xs font-normal text-slate-400"> / yr</span>
              </div>
            </div>
          </div>

          {/* Tenant Particulars */}
          <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-bold text-slate-300">
              <span className="flex items-center gap-1.5 text-indigo-400">
                <User className="w-3.5 h-3.5" />
                Active Tenant Particulars
              </span>
              <span className="text-[11px] text-slate-500">
                {unit.status === 'OCCUPIED' ? 'Tenanted' : 'Vacant'}
              </span>
            </div>

            {unit.tenantName ? (
              <div className="space-y-2 pt-1 text-xs">
                <div className="font-semibold text-slate-100 text-sm">
                  {unit.tenantName}
                </div>
                {unit.tenantPhone && (
                  <div className="flex items-center gap-2 text-slate-400">
                    <Phone className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <a href={`tel:${unit.tenantPhone}`} className="hover:text-indigo-400 transition">
                      {unit.tenantPhone}
                    </a>
                  </div>
                )}
                {unit.tenantEmail && (
                  <div className="flex items-center gap-2 text-slate-400">
                    <Mail className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <a href={`mailto:${unit.tenantEmail}`} className="hover:text-indigo-400 transition">
                      {unit.tenantEmail}
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 italic pt-1">
                This unit is currently vacant or available for letting.
              </p>
            )}
          </div>

          {/* Unit Notes */}
          {unit.notes && (
            <div className="p-3 rounded-xl bg-slate-950/40 border border-slate-800/60 text-xs text-slate-400">
              <span className="text-[10px] text-slate-500 font-semibold block uppercase tracking-wider mb-1">
                Unit Notes
              </span>
              {unit.notes}
            </div>
          )}

          {/* Actions Footer */}
          <div className="flex items-center justify-between pt-3 border-t border-slate-800 text-xs">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer font-medium"
            >
              Close
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  window.location.href = `/company/${compSlug}/ledger?type=PROPERTY&entityId=${unit._id}`;
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shadow-md shadow-indigo-600/20 transition cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Unit Ledger</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  window.location.href = `/company/${compSlug}/rent`;
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shadow-md shadow-emerald-600/20 transition cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>Collect Rent</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

export function PropertiesPage({ onSelectProperty, selectedCompany }) {
  const compSlug = selectedCompany?.slug || 'old-street';
  const initialCache = getApiCache('/properties', {
    params: {
      search: '',
      tenure: undefined,
    },
  });
  const [properties, setProperties] = useState(initialCache?.data?.properties || []);
  const [buildings, setBuildings] = useState(initialCache?.data?.buildings || []);
  const [summary, setSummary] = useState(initialCache?.data?.summary || null);
  const [loading, setLoading] = useState(!initialCache?.data?.properties);
  const [search, setSearch] = useState('');
  const [tenureFilter, setTenureFilter] = useState('');
  const [portfolioViewMode, setPortfolioViewMode] = useState('UNITS'); // 'UNITS' (default) | 'BUILDINGS'

  // Property Create / Edit Modal State
  const [showModal, setShowModal] = useState(false);
  const [editingProperty, setEditingProperty] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Property Dedicated Dashboard State
  const [selectedProperty, setSelectedProperty] = useState(null);
  const [detailedPropertyData, setDetailedPropertyData] = useState(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailTab, setDetailTab] = useState('overview');
  const [expandedPropertyIds, setExpandedPropertyIds] = useState(new Set());
  const [selectedUnit, setSelectedUnit] = useState(null);

  const togglePropertyExpansion = (propertyId, e) => {
    if (e) e.stopPropagation();
    setExpandedPropertyIds((prev) => {
      const next = new Set(prev);
      if (next.has(propertyId)) {
        next.delete(propertyId);
      } else {
        next.add(propertyId);
      }
      return next;
    });
  };

  const [formData, setFormData] = useState({
    name: '',
    propertyType: 'Residential',
    contractualRent: '',
    rentFrequency: 'MONTHLY',
    status: 'Available',
    tenantName: '',
    addressLine1: '',
    addressLine2: '',
    city: 'London',
    postcode: '',
    tenure: 'FREEHOLD',
    ownershipEntity: 'Personal',
    purchasePrice: '',
    currentValuation: '',
    epcRating: 'C',
    gasSafetyExpiryDate: '',
    eicrExpiryDate: '',
    notes: '',
    leaseholdRecord: createEmptyLeaseholdRecord(),
  });

  const loadProperties = async (forceRefresh = false) => {
    if (properties.length === 0 || forceRefresh) {
      setLoading(true);
    }
    try {
      const res = await propertiesAPI.getAll({
        search,
        tenure: tenureFilter || undefined,
      }, { forceRefresh });
      if (res?.success) {
        setProperties(res.data.properties || []);
        setBuildings(res.data.buildings || []);
        setSummary(res.data.summary || null);
      }
    } catch (err) {
      console.error('Failed to load properties:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProperties();
  }, [search, tenureFilter]);

  // Open Property Dashboard
  const handleOpenDetails = async (prop, e, defaultTab = null) => {
    if (e) e.stopPropagation();
    setSelectedProperty(prop);
    setDetailedPropertyData(prop);
    setLoadingDetails(true);
    // If property is an umbrella building with multiple units and NOT an individual unit child, default to 'units' tab; otherwise overview
    const isChild = prop.isMultiUnitChild || prop.isUnit;
    const targetTab = defaultTab || (prop.units && prop.units.length > 1 && !isChild ? 'units' : 'overview');
    setDetailTab(targetTab);
    if (onSelectProperty) onSelectProperty(prop._id);

    try {
      const res = await propertiesAPI.getById(prop._id);
      if (res?.success && res.data) {
        setDetailedPropertyData(res.data);
      }
    } catch (err) {
      console.error('Failed to load full property details:', err);
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleRefreshDetails = async () => {
    const id = selectedProperty?._id || detailedPropertyData?._id;
    if (!id) return;
    setLoadingDetails(true);
    try {
      const res = await propertiesAPI.getById(id);
      if (res?.success && res.data) {
        setDetailedPropertyData(res.data);
      }
    } catch (err) {
      console.error('Failed to refresh property details:', err);
    } finally {
      setLoadingDetails(false);
    }
  };

  // Close Property Dashboard & return to Portfolio list
  const handleCloseDetails = () => {
    setSelectedProperty(null);
    setDetailedPropertyData(null);
    setDetailTab('overview');
  };

  // Property Create / Edit Handlers
  const handleOpenCreate = () => {
    setEditingProperty(null);
    setFormData({
      name: '',
      propertyType: 'Residential',
      contractualRent: '',
      rentFrequency: 'MONTHLY',
      status: 'Available',
      tenantName: '',
      addressLine1: '',
      addressLine2: '',
      city: 'London',
      postcode: '',
      tenure: 'FREEHOLD',
      ownershipEntity: selectedCompany?.name || 'Personal',
      purchasePrice: '',
      currentValuation: '',
      epcRating: 'C',
      gasSafetyExpiryDate: '',
      eicrExpiryDate: '',
      notes: '',
      leaseholdRecord: createEmptyLeaseholdRecord(),
    });
    setFormError('');
    setShowModal(true);
  };

  const handleOpenEdit = (prop, e) => {
    if (e) e.stopPropagation();
    setEditingProperty(prop);
    setFormData({
      name: prop.name || '',
      propertyType: prop.propertyType || 'Residential',
      contractualRent: prop.contractualRent !== undefined && prop.contractualRent !== null ? String(prop.contractualRent) : '',
      rentFrequency: prop.rentFrequency || 'MONTHLY',
      status: prop.status || 'Available',
      tenantName: prop.tenantName || '',
      addressLine1: prop.addressLine1 || '',
      addressLine2: prop.addressLine2 || '',
      city: prop.city || 'London',
      postcode: prop.postcode || '',
      tenure: prop.tenure || 'FREEHOLD',
      ownershipEntity: prop.ownershipEntity || selectedCompany?.name || 'Personal',
      purchasePrice: prop.purchasePrice || '',
      currentValuation: prop.currentValuation || '',
      epcRating: prop.compliance?.epcRating || 'C',
      gasSafetyExpiryDate: prop.compliance?.gasSafetyExpiryDate ? prop.compliance.gasSafetyExpiryDate.slice(0, 10) : '',
      eicrExpiryDate: prop.compliance?.eicrExpiryDate ? prop.compliance.eicrExpiryDate.slice(0, 10) : '',
      notes: prop.notes || '',
      leaseholdRecord: normalizeLeaseholdRecord(prop.leaseholdRecord),
    });
    setFormError('');
    setShowModal(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setFormError('');

    try {
      const payload = {
        name: formData.name.trim(),
        propertyType: formData.propertyType,
        contractualRent: Number(formData.contractualRent) || 0,
        rentFrequency: formData.rentFrequency,
        status: formData.status,
        tenantName: formData.tenantName.trim(),
        addressLine1: formData.addressLine1.trim(),
        addressLine2: formData.addressLine2.trim(),
        city: formData.city.trim(),
        postcode: formData.postcode.trim().toUpperCase(),
        tenure: formData.tenure,
        ownershipEntity: formData.ownershipEntity.trim(),
        purchasePrice: Number(formData.purchasePrice) || 0,
        currentValuation: Number(formData.currentValuation) || Number(formData.purchasePrice) || 0,
        compliance: {
          epcRating: formData.epcRating,
          gasSafetyExpiryDate: formData.gasSafetyExpiryDate || null,
          eicrExpiryDate: formData.eicrExpiryDate || null,
        },
        notes: formData.notes.trim(),
      };

      const isLeaseProperty =
        formData.tenure === 'LEASEHOLD' || formData.tenure === 'SHARE_OF_FREEHOLD';
      if (isLeaseProperty) {
        const leasePayload = buildLeaseholdPayload(formData.leaseholdRecord);
        payload.leaseholdRecord = leasePayload;
        payload.leaseDetails = {
          leaseYearsRemaining: leasePayload.remainingYearsAtPurchase ?? null,
          groundRentAnnual: leasePayload.currentAnnualGroundRent ?? 0,
          serviceChargeAnnual: leasePayload.currentAnnualServiceCharge ?? 0,
        };
      }

      if (editingProperty) {
        await propertiesAPI.update(editingProperty._id, payload);
        if (selectedProperty && selectedProperty._id === editingProperty._id) {
          const detailRes = await propertiesAPI.getById(editingProperty._id);
          if (detailRes?.success && detailRes.data) {
            setDetailedPropertyData(detailRes.data);
          }
        }
      } else {
        await propertiesAPI.create(payload);
      }

      setShowModal(false);
      loadProperties();
    } catch (err) {
      setFormError(err.response?.data?.message || 'Failed to save property.');
    } finally {
      setSubmitting(false);
    }
  };

  // Helper styles for EPC
  const getEpcBadgeStyle = (rating) => {
    switch (rating) {
      case 'A': return 'bg-emerald-600 text-white';
      case 'B': return 'bg-emerald-500 text-white';
      case 'C': return 'bg-lime-500 text-slate-950 font-black';
      case 'D': return 'bg-amber-400 text-slate-950 font-black';
      case 'E': return 'bg-orange-500 text-white';
      case 'F': return 'bg-rose-500 text-white';
      case 'G': return 'bg-red-700 text-white';
      default: return 'bg-slate-700 text-slate-300';
    }
  };

  // Helper styles for Statutory Compliance Dates
  const getComplianceStatus = (dateStr) => {
    if (!dateStr) return { status: 'MISSING', label: 'Not Recorded', color: 'text-slate-400', badge: 'bg-slate-800 text-slate-400 border-slate-700' };
    const d = new Date(dateStr);
    const now = new Date();
    const diffDays = Math.ceil((d - now) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) {
      return { status: 'EXPIRED', label: `Expired (${formatUKDate(dateStr)})`, color: 'text-rose-400', badge: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };
    } else if (diffDays <= 30) {
      return { status: 'EXPIRING SOON', label: `Expires in ${diffDays}d (${formatUKDate(dateStr)})`, color: 'text-amber-400', badge: 'bg-amber-500/10 text-amber-400 border-amber-500/20' };
    } else {
      return { status: 'VALID', label: `Valid until ${formatUKDate(dateStr)}`, color: 'text-emerald-400', badge: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' };
    }
  };

  const propDetail = detailedPropertyData || selectedProperty;
  const mortgagesList = propDetail?.mortgages || [];
  const schedulesList = propDetail?.schedules || [];
  const transactionsList = propDetail?.recentTransactions || [];

  // =========================================================================
  // VIEW 1: FULL DEDICATED PROPERTY DASHBOARD
  // =========================================================================
  if (selectedProperty) {
    // Null until the property has a real value.
    const ltvVal = propDetail?.ltv ?? null;
    const grossYieldVal = propDetail?.grossYield ?? null;
    const annualRentVal = propDetail?.annualRent || ((propDetail?.contractualRent || 0) * (propDetail?.rentFrequency === 'ANNUALLY' ? 1 : 12));
    const gasStatus = getComplianceStatus(propDetail?.compliance?.gasSafetyExpiryDate);
    const eicrStatus = getComplianceStatus(propDetail?.compliance?.eicrExpiryDate);

    return (
      <div key={`property-detail-${selectedProperty._id || 'view'}`} className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 page-anim-slide-right">
        {/* Navigation Breadcrumb Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
          <div className="flex items-center gap-3">
            <button
              onClick={handleCloseDetails}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-800 text-xs font-semibold transition cursor-pointer shadow-sm"
              title="Return to properties portfolio list"
            >
              <ArrowLeft className="w-4 h-4 text-slate-400" />
              <span>Back to Properties</span>
            </button>
            <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400">
              <button onClick={handleCloseDetails} className="hover:text-white transition cursor-pointer">Properties</button>
              <ChevronRight className="w-3.5 h-3.5 text-slate-600" />
              {propDetail?.parentPropertyName && (
                <>
                  <span className="text-slate-400">{propDetail.parentPropertyName}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-600" />
                </>
              )}
              <span className="text-white font-semibold">{propDetail?.name}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 self-start sm:self-auto">
            <button
              onClick={handleRefreshDetails}
              disabled={loadingDetails}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-semibold border border-slate-800 transition cursor-pointer disabled:opacity-50"
              title="Refresh property data"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-slate-400 ${loadingDetails ? 'animate-spin text-indigo-400' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              onClick={() => setDetailTab('documents')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-md shadow-emerald-600/20 transition cursor-pointer"
              title="Upload document, safety certificate or legal deed"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload Document</span>
            </button>
            <button
              onClick={(e) => handleOpenEdit(propDetail, e)}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-lg shadow-indigo-600/20 transition cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit Property</span>
            </button>
          </div>
        </div>

        {/* Property Hero Card */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-5 sm:p-7 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500/5 rounded-full blur-3xl pointer-events-none" />

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 relative z-10">
            <div className="space-y-2">
              <div className="flex items-center gap-2.5 flex-wrap">
                <div className="p-2.5 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
                  {propDetail?.propertyType === 'Shop' || propDetail?.name?.toLowerCase().includes('shop') ? (
                    <Store className="w-6 h-6 text-amber-400" />
                  ) : (
                    <Building2 className="w-6 h-6 text-indigo-400" />
                  )}
                </div>
                <div>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h1 className="text-xl sm:text-2xl lg:text-3xl font-extrabold text-white tracking-tight">
                      {propDetail?.name}
                    </h1>
                    {propDetail?.parentPropertyName && (
                      <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                        Unit inside {propDetail.parentPropertyName}
                      </span>
                    )}
                  </div>
                  <div className="text-xs sm:text-sm text-slate-400 flex items-center gap-1.5 mt-0.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>
                      {propDetail?.addressLine1}
                      {propDetail?.addressLine2 ? `, ${propDetail.addressLine2}` : ''}
                      {propDetail?.city ? `, ${propDetail.city}` : ''}
                      {propDetail?.postcode ? ` (${propDetail.postcode})` : ''}
                    </span>
                  </div>
                </div>
              </div>

              {/* Status and Classification Badges */}
              <div className="flex items-center gap-2 pt-2 flex-wrap">
                <span
                  className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                    propDetail?.status === 'Occupied'
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                      : propDetail?.status === 'Active'
                      ? 'bg-sky-500/10 text-sky-400 border-sky-500/20'
                      : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20'
                  }`}
                >
                  {propDetail?.status || 'Available'}
                </span>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                  {propDetail?.propertyType?.replace(/_/g, ' ')}
                </span>
                {!propDetail?.isUnit && !propDetail?.isMultiUnitChild && propDetail?.units?.length > 1 && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                    {propDetail.units.length} Units
                  </span>
                )}
                {(propDetail?.isUnit || propDetail?.isMultiUnitChild) && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                    Individual Unit
                  </span>
                )}
                {propDetail?.floor && (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                    Floor: {propDetail.floor}
                  </span>
                )}
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                  {propDetail?.tenure?.replace(/_/g, ' ')}
                </span>
                {propDetail?.ownershipEntity && (
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-800/80 text-slate-400 border border-slate-700/80">
                    Entity: {propDetail.ownershipEntity}
                  </span>
                )}
                {propDetail?.compliance?.epcRating && (
                  <span className={`text-[11px] font-black px-2 py-0.5 rounded-lg shadow-sm ${getEpcBadgeStyle(propDetail.compliance.epcRating)}`}>
                    EPC {propDetail.compliance.epcRating}
                  </span>
                )}
              </div>
            </div>

            {/* Quick Hero Financial Pill */}
            <div className="bg-slate-950/80 border border-slate-800/80 rounded-2xl p-4 sm:p-5 flex items-center justify-between sm:justify-start gap-6 self-start lg:self-auto shrink-0 w-full sm:w-auto">
              <div>
                <span className="text-[10px] text-slate-500 uppercase font-semibold tracking-wider block">
                  Contractual Rent
                </span>
                <div className="text-xl sm:text-2xl font-extrabold text-emerald-400 font-display tabular-nums mt-0.5">
                  {formatGBP(propDetail?.contractualRent || 0)}
                  <span className="text-xs font-normal text-slate-400">
                    {' '}/ {propDetail?.rentFrequency === 'ANNUALLY' ? 'yr' : 'mo'}
                  </span>
                </div>
              </div>
              <div className="h-9 w-px bg-slate-800" />
              <div>
                <span className="text-[10px] text-slate-500 uppercase font-semibold tracking-wider block">
                  Current Valuation
                </span>
                <div className="text-xl sm:text-2xl font-extrabold text-white font-display tabular-nums mt-0.5">
                  {formatValue(propDetail?.valuation)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 6 Executive Financial KPI Cards */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
          <div className="executive-card rounded-2xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Monthly Rent</span>
              <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400">
                <Receipt className="w-4 h-4" />
              </div>
            </div>
            <div className="text-lg sm:text-xl font-extrabold text-emerald-400 tabular-nums font-display">
              {formatGBP(propDetail?.contractualRent || 0)}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">{formatGBP(annualRentVal)} / year</div>
          </div>

          <div className="executive-card rounded-2xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Valuation</span>
              <div className="p-1.5 rounded-lg bg-sky-500/10 text-sky-400">
                <TrendingUp className="w-4 h-4" />
              </div>
            </div>
            <div className="text-lg sm:text-xl font-extrabold text-white tabular-nums font-display">
              {formatValue(propDetail?.valuation)}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Appraisal basis</div>
          </div>

          <div className="executive-card rounded-2xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Mortgage Debt</span>
              <div className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400">
                <Landmark className="w-4 h-4" />
              </div>
            </div>
            <div className="text-lg sm:text-xl font-extrabold text-rose-300 tabular-nums font-display">
              {formatGBP(propDetail?.totalMortgageDebt || 0)}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              {mortgagesList.length} Active {mortgagesList.length === 1 ? 'Mortgage' : 'Mortgages'}
            </div>
          </div>

          <div className="executive-card rounded-2xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Net Equity</span>
              <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400">
                <ShieldCheck className="w-4 h-4" />
              </div>
            </div>
            <div className="text-lg sm:text-xl font-extrabold text-emerald-400 tabular-nums font-display">
              {formatValue(propDetail?.equity)}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Asset Value − Debt</div>
          </div>

          <div className="executive-card rounded-2xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Loan-to-Value</span>
              <div className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400">
                <Percent className="w-4 h-4" />
              </div>
            </div>
            <div className="text-lg sm:text-xl font-extrabold text-indigo-300 tabular-nums font-display">
              {ltvVal === null ? 'Not valued' : `${ltvVal}%`}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">
              {ltvVal === null ? 'Enter the real value to see this' : ltvVal === 0 ? (mortgagesList.length ? 'Mortgage balance not entered' : 'Unencumbered') : ltvVal < 60 ? 'Low Gearing' : ltvVal <= 75 ? 'Moderate' : 'High Gearing'}
            </div>
          </div>

          <div className="executive-card rounded-2xl p-4 relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Gross Yield</span>
              <div className="p-1.5 rounded-lg bg-amber-500/10 text-amber-400">
                <DollarSign className="w-4 h-4" />
              </div>
            </div>
            <div className="text-lg sm:text-xl font-extrabold text-amber-300 tabular-nums font-display">
              {grossYieldVal === null ? 'Not valued' : `${grossYieldVal}%`}
            </div>
            <div className="text-[11px] text-slate-400 mt-1">Annual Rent / Value</div>
          </div>
        </div>

        {/* ── Tab Navigation Bar ─────────────────────────────── */}
        <div className="flex items-center gap-0.5 border-b border-slate-800 overflow-x-auto bg-slate-900/60 rounded-t-2xl px-3">
          {[
            { id: 'overview',   label: 'Overview' },
            ...(!propDetail?.isUnit && !propDetail?.isMultiUnitChild && propDetail?.units && propDetail.units.length > 1
              ? [{ id: 'units', label: `Units (${propDetail.units.length})` }]
              : []),
            { id: 'rent',       label: 'Rent Ledger' },
            { id: 'financials', label: 'Financials' },
            { id: 'charges',    label: 'Service Charges' },
            { id: 'documents',  label: 'Documents' },
            { id: 'appliances', label: 'Appliances' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setDetailTab(tab.id)}
              className={`px-3 py-2.5 text-xs font-semibold whitespace-nowrap border-b-2 transition-colors ${
                detailTab === tab.id
                  ? 'border-indigo-500 text-indigo-400'
                  : 'border-transparent text-slate-500 hover:text-slate-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* ── Tab Panels ─────────────────────────────────────── */}
        <div className="space-y-5">

          {/* OVERVIEW TAB — Modules 1-4 in 2-col grid */}
          {detailTab === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Module 1: Tenancy & Rent Roll */}
              <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-bold text-white">Tenancy &amp; Rent Roll</h3>
              </div>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  propDetail?.status === 'Occupied' || propDetail?.tenantName
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {propDetail?.status === 'Occupied' || propDetail?.tenantName ? 'Occupied / Tenanted' : 'Vacant / Unlet'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[11px] text-slate-500 block font-medium">Current Tenant</span>
                <span className="text-sm font-bold text-slate-200 mt-1 block truncate">
                  {propDetail?.tenancy?.tenantId?.fullName || propDetail?.tenantName || 'No Active Tenant'}
                </span>
                {(propDetail?.tenancy?.tenantId?.email || propDetail?.tenancy?.tenantId?.phone) && (
                  <div className="mt-2 space-y-1 text-[11px] text-slate-400 border-t border-slate-800/60 pt-2">
                    {propDetail.tenancy.tenantId.email && (
                      <div className="flex items-center gap-1.5 truncate">
                        <Mail className="w-3 h-3 text-slate-500 shrink-0" />
                        <span className="truncate">{propDetail.tenancy.tenantId.email}</span>
                      </div>
                    )}
                    {propDetail.tenancy.tenantId.phone && (
                      <div className="flex items-center gap-1.5">
                        <Phone className="w-3 h-3 text-slate-500 shrink-0" />
                        <span>{propDetail.tenancy.tenantId.phone}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[11px] text-slate-500 block font-medium">Rent Terms</span>
                <span className="text-sm font-extrabold text-emerald-400 font-display mt-1 block">
                  {formatGBP(propDetail?.contractualRent || 0)}
                  <span className="text-xs font-normal text-slate-400">
                    {' '}/ {propDetail?.rentFrequency || 'MONTHLY'}
                  </span>
                </span>
                <div className="mt-2 text-[11px] text-slate-400 border-t border-slate-800/60 pt-2">
                  Due Day: <span className="text-slate-300 font-semibold">{propDetail?.tenancy?.rentDueDay || 1}st of month</span>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[11px] text-slate-500 block font-medium">Agreement Reference</span>
                <span className="text-xs font-semibold text-slate-300 mt-1 block">
                  {propDetail?.tenancy?.agreementReference || 'Direct Tenancy Record'}
                </span>
                <div className="mt-1 text-[11px] text-slate-500">
                  Status: <span className="text-slate-400">{propDetail?.tenancy?.status || 'Active'}</span>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[11px] text-slate-500 block font-medium">Agreement Term</span>
                <span className="text-xs font-semibold text-slate-300 mt-1 block">
                  {propDetail?.tenancy?.startDate ? formatUKDate(propDetail.tenancy.startDate) : 'Open'}
                  {' → '}
                  {propDetail?.tenancy?.endDate ? formatUKDate(propDetail.tenancy.endDate) : 'Rolling Periodic'}
                </span>
                <div className="mt-1 text-[11px] text-slate-500">
                  Deposit: <span className="text-slate-300 font-semibold">{formatGBP(propDetail?.tenancy?.depositAmount || 0)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Module 2: UK Statutory Compliance */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-bold text-white">UK Statutory Compliance</h3>
              </div>
              <span className="text-[10px] text-slate-400 font-medium">Mandatory Landlord Standards</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* EPC Rating */}
              <div className="bg-slate-950/60 border border-slate-800/60 rounded-xl p-3.5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400">EPC Energy</span>
                    <span className={`text-xs px-2 py-0.5 rounded font-black shadow-sm ${getEpcBadgeStyle(propDetail?.compliance?.epcRating)}`}>
                      Band {propDetail?.compliance?.epcRating || 'N/A'}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-2">
                    UK MEES standard requires Band E minimum.
                  </p>
                </div>
                <div className="pt-2 border-t border-slate-800/60 text-[10px] text-slate-400 font-medium">
                  {propDetail?.compliance?.epcRating && propDetail.compliance.epcRating <= 'E' ? 'Legally Compliant' : 'Review Required'}
                </div>
              </div>

              {/* Gas Safety CP12 */}
              <div className="bg-slate-950/60 border border-slate-800/60 rounded-xl p-3.5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400">Gas Safety (CP12)</span>
                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${gasStatus.badge}`}>
                      {gasStatus.status}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-2">
                    Annual statutory gas inspection check.
                  </p>
                </div>
                <div className="pt-2 border-t border-slate-800/60 text-[10px] text-slate-300 font-medium truncate">
                  {gasStatus.label}
                </div>
              </div>

              {/* Electrical EICR */}
              <div className="bg-slate-950/60 border border-slate-800/60 rounded-xl p-3.5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400">Electrical (EICR)</span>
                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${eicrStatus.badge}`}>
                      {eicrStatus.status}
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-2">
                    5-year mandatory wiring certificate.
                  </p>
                </div>
                <div className="pt-2 border-t border-slate-800/60 text-[10px] text-slate-300 font-medium truncate">
                  {eicrStatus.label}
                </div>
              </div>
            </div>

            {propDetail?.notes && (
              <div className="pt-2 border-t border-slate-800/80 text-xs">
                <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-1">Property Notes</span>
                <p className="text-slate-300 text-xs whitespace-pre-wrap">{propDetail.notes}</p>
              </div>
            )}

            <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between">
              <span className="text-[11px] text-slate-400">Compliance records &amp; certificates</span>
              <button
                type="button"
                onClick={() => setDetailTab('documents')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/30 text-xs font-semibold transition cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload / View Documents</span>
              </button>
            </div>
          </div>

          {/* Module 3: Mortgages & Financing */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <Landmark className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-bold text-white">Mortgage &amp; Financing Liabilities</h3>
              </div>
              <span className="text-xs font-bold text-rose-300">
                {formatGBP(propDetail?.totalMortgageDebt || 0)} Total Debt
              </span>
            </div>

            {mortgagesList.length === 0 ? (
              <div className="bg-slate-950/60 border border-dashed border-slate-800 rounded-2xl p-6 text-center space-y-2">
                <ShieldCheck className="w-8 h-8 text-emerald-400 mx-auto" />
                <div className="text-xs font-bold text-slate-200">100% Unencumbered Asset</div>
                <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
                  No active mortgage liabilities or lender charges are secured against this property. Full unencumbered equity retained.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {mortgagesList.map((mtg) => (
                  <div
                    key={mtg._id}
                    className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-xs font-bold text-white flex items-center gap-2">
                        <span>{mtg.lenderName}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                          {mtg.accountReference}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-1">
                        Rate: <span className="text-slate-200 font-semibold">{mtg.interestRate}%</span> · Type: <span className="text-slate-200 font-semibold">{mtg.repaymentType?.replace('_', ' ')}</span>
                        {mtg.paymentAccountId?.name && (
                          <span> · Serviced from {mtg.paymentAccountId.name}</span>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-[10px] text-slate-500 uppercase font-medium">Outstanding Principal</div>
                      <div className="text-sm font-bold text-rose-300 tabular-nums">
                        {formatGBP(mtg.outstandingPrincipalBalance)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Monthly: {formatGBP(mtg.monthlyPaymentAmount)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Module 4: Property Particulars & Legal Title */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-bold text-white">Particulars &amp; Legal Title</h3>
              </div>
              <span className="text-[10px] text-slate-400 font-medium">HMRC &amp; Land Registry Specs</span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[10px] text-slate-500 uppercase font-semibold block">Tenure Type</span>
                <span className="text-xs font-bold text-slate-200 mt-1 block">
                  {propDetail?.tenure?.replace(/_/g, ' ') || 'Freehold'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[10px] text-slate-500 uppercase font-semibold block">Ownership Entity</span>
                <span className="text-xs font-bold text-slate-200 mt-1 block">
                  {propDetail?.ownershipEntity || selectedCompany?.name || 'Personal'}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[10px] text-slate-500 uppercase font-semibold block">Historical Cost Basis</span>
                <span className="text-xs font-bold text-slate-300 mt-1 block tabular-nums">
                  {formatGBP(propDetail?.purchasePrice || 0)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60">
                <span className="text-[10px] text-slate-500 uppercase font-semibold block">Current Valuation</span>
                <span className="text-xs font-bold text-white mt-1 block tabular-nums">
                  {formatValue(propDetail?.valuation)}
                </span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800/60 text-xs">
              <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-1">Official Postal Address</span>
              <p className="text-slate-200 font-medium">
                {propDetail?.addressLine1}
                {propDetail?.addressLine2 ? `, ${propDetail.addressLine2}` : ''}
                {propDetail?.city ? `, ${propDetail.city}` : ''}
                {propDetail?.postcode ? ` - ${propDetail.postcode}` : ''}
              </p>
            </div>
          </div>
          </div>
          )} {/* end overview tab */}

          {/* ── UNITS TAB ───────────────────────────── */}
          {detailTab === 'units' && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Home className="w-4 h-4 text-indigo-400" />
                    <span>Property Units Breakdown</span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Individual lettable shops, flats, and units within {propDetail?.name}.
                  </p>
                </div>
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  {propDetail?.units?.length || 0} Units Registered
                </span>
              </div>

              {(!propDetail?.units || propDetail.units.length === 0) ? (
                <div className="bg-slate-950/60 border border-dashed border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                  This property is configured as a single standalone unit.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {propDetail.units.map((u, uIdx) => {
                    const isShop = u.unitType === 'RETAIL_SHOP' || u.unitName?.toLowerCase().includes('shop');
                    const UnitIcon = isShop ? Store : Home;
                    const monthlyRent = u.contractualRent || u.targetRent || 0;
                    const annualRent = monthlyRent * 12;

                    return (
                      <div
                        key={u._id || uIdx}
                        onClick={() => setSelectedUnit({ ...u, parentPropertyName: propDetail?.name })}
                        className="bg-slate-950/90 hover:bg-slate-850 border border-slate-800 hover:border-slate-700/80 rounded-2xl p-5 transition cursor-pointer flex flex-col justify-between group shadow-sm hover:shadow-xl"
                      >
                        <div className="space-y-3">
                          {/* Unit Header */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <h4 className="text-sm font-bold text-white group-hover:text-indigo-400 transition truncate flex items-center gap-1.5">
                                <UnitIcon className={`w-4 h-4 shrink-0 ${isShop ? 'text-amber-400' : 'text-indigo-400'}`} />
                                <span className="truncate">{u.unitName}</span>
                              </h4>
                              <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-1">
                                <span>Floor: {u.floor || 'Ground'}</span>
                                {u.floorAreaSqFt > 0 && <span>• {u.floorAreaSqFt} sq ft</span>}
                              </div>
                            </div>
                            <div className="flex flex-col items-end gap-1 shrink-0">
                              <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full border ${
                                u.status === 'OCCUPIED'
                                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                  : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}>
                                {u.status || 'AVAILABLE'}
                              </span>
                              <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border ${
                                isShop
                                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                  : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30'
                              }`}>
                                {isShop ? 'Shop' : 'Flat'}
                              </span>
                            </div>
                          </div>

                          {/* Rent Highlight Box */}
                          <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800/80 flex items-center justify-between">
                            <div>
                              <span className="text-[10px] text-slate-500 uppercase tracking-wider block font-semibold">
                                Contractual Rent
                              </span>
                              <div className="text-base font-extrabold text-emerald-400 font-display tabular-nums mt-0.5">
                                {formatGBP(monthlyRent)}
                                <span className="text-[11px] font-normal text-slate-400"> / mo</span>
                              </div>
                              <span className="text-[10px] text-slate-500 tabular-nums">
                                {formatGBP(annualRent)} / yr
                              </span>
                            </div>

                            <div className="text-right max-w-[140px]">
                              <span className="text-[10px] text-slate-500 uppercase tracking-wider block font-semibold">
                                Tenant
                              </span>
                              {u.tenantName ? (
                                <div>
                                  <span className="text-xs font-semibold text-slate-200 truncate block mt-0.5" title={u.tenantName}>
                                    {u.tenantName}
                                  </span>
                                  {u.tenantPhone && (
                                    <span className="text-[10px] text-slate-400 truncate block">
                                      {u.tenantPhone}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[11px] text-slate-500 italic">Vacant / Unlet</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Action row */}
                        <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedUnit({ ...u, parentPropertyName: propDetail?.name });
                            }}
                            className="text-slate-400 hover:text-white transition cursor-pointer text-[11px] py-1 px-2 rounded-lg hover:bg-slate-800 flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5 text-indigo-400" />
                            <span>View Particulars</span>
                          </button>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const compSlug = selectedCompany?.slug || 'old-street';
                                window.location.href = `/company/${compSlug}/ledger?type=PROPERTY&entityId=${u._id}`;
                              }}
                              className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/20 hover:bg-indigo-500/20 transition font-semibold text-[11px]"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>Unit Ledger</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const compSlug = selectedCompany?.slug || 'old-street';
                                window.location.href = `/company/${compSlug}/rent`;
                              }}
                              className="text-emerald-400 hover:text-emerald-300 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/20 transition font-semibold text-[11px]"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              <span>Rent</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ── RENT LEDGER TAB ─────────────────────── */}
          {detailTab === 'rent' && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-emerald-400" />
                    <span>Rent Billing &amp; Schedule Register</span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Contractual rent billing records and payment reconciliation for this property.
                  </p>
                </div>
                <span className="text-[11px] text-slate-500">{schedulesList.length} Records</span>
              </div>

              {schedulesList.length === 0 ? (
                <div className="bg-slate-950/60 border border-dashed border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                  No rent billing schedules generated for this property yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[10px] uppercase tracking-wider text-slate-400 bg-slate-950/80 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">Billing Month</th>
                        <th className="py-2.5 px-3">Due Date</th>
                        <th className="py-2.5 px-3 text-right">Rent Due</th>
                        <th className="py-2.5 px-3 text-right">Collected</th>
                        <th className="py-2.5 px-3 text-right">Outstanding</th>
                        <th className="py-2.5 px-3 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-slate-300">
                      {schedulesList.map((sched) => {
                        const balance = Math.max(0, (sched.amountDue || 0) - (sched.amountPaid || 0));
                        return (
                          <tr key={sched._id} className="hover:bg-slate-850/50 transition">
                            <td className="py-2.5 px-3 font-semibold text-white">{sched.billingMonth}</td>
                            <td className="py-2.5 px-3 text-slate-400">{formatUKDate(sched.dueDate)}</td>
                            <td className="py-2.5 px-3 text-right font-medium text-slate-200">{formatGBP(sched.amountDue)}</td>
                            <td className="py-2.5 px-3 text-right font-medium text-emerald-400">{formatGBP(sched.amountPaid)}</td>
                            <td className={`py-2.5 px-3 text-right font-bold ${balance > 0 ? 'text-rose-400' : 'text-slate-500'}`}>
                              {formatGBP(balance)}
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                sched.status === 'PAID' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                : sched.status === 'OVERDUE' ? 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                                : sched.status === 'PARTIALLY_PAID' ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                                : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}>
                                {sched.status}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )} {/* end rent tab */}

          {/* ── FINANCIALS TAB ──────────────────────── */}
          {detailTab === 'financials' && (
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-indigo-400" />
                    <span>Recent Financial Operations</span>
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Income receipts and operational expenses posted to this property.
                  </p>
                </div>
                <span className="text-[11px] text-slate-500">{transactionsList.length} Transactions</span>
              </div>

              {transactionsList.length === 0 ? (
                <div className="bg-slate-950/60 border border-dashed border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                  No financial operations recorded for this property yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-[10px] uppercase tracking-wider text-slate-400 bg-slate-950/80 border-b border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">Description</th>
                        <th className="py-2.5 px-3">Category</th>
                        <th className="py-2.5 px-3">Account</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-slate-300">
                      {transactionsList.map((tx) => {
                        const isIncome = tx.direction === 'IN' || tx.type === 'RENT_RECEIPT' || tx.type === 'OTHER_INCOME';
                        return (
                          <tr key={tx._id} className="hover:bg-slate-850/50 transition">
                            <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">{formatUKDate(tx.transactionDate)}</td>
                            <td className="py-2.5 px-3 font-medium text-white max-w-xs truncate">{tx.description || 'Property Transaction'}</td>
                            <td className="py-2.5 px-3 text-slate-400">{tx.categoryId?.name || tx.type}</td>
                            <td className="py-2.5 px-3 text-slate-400">{tx.accountId?.name || (tx.gvKind ? 'JV' : 'Bank Account')}</td>
                            <td className={`py-2.5 px-3 text-right font-bold tabular-nums ${isIncome ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {isIncome ? '+' : '-'} {formatGBP(tx.amount)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )} {/* end financials tab */}

          {/* ── SERVICE CHARGES TAB ─────────────────── */}
          {detailTab === 'charges' && (
            <PropertyChargesSection
              propertyId={propDetail?._id}
              propertyName={propDetail?.name}
              companyId={selectedCompany}
              onRefreshParent={handleRefreshDetails}
            />
          )} {/* end charges tab */}

          {/* ── DOCUMENTS TAB ───────────────────────── */}
          {detailTab === 'documents' && (
            <PropertyComplianceSection
              propertyId={propDetail?._id}
              propertyName={propDetail?.name}
              onRefreshParent={handleRefreshDetails}
            />
          )} {/* end documents tab */}

          {/* ── APPLIANCES TAB ──────────────────────── */}
          {detailTab === 'appliances' && (
            <PropertyAppliancesSection
              propertyId={propDetail?._id}
              propertyName={propDetail?.name}
              appliances={detailedPropertyData?.appliances || []}
              onRefresh={handleRefreshDetails}
            />
          )} {/* end appliances tab */}

        </div> {/* end tab panels */}

        {/* Modal for editing property details */}
        {showModal && renderEditModal()}

        {/* Modal for individual unit particulars */}
        {selectedUnit && (
          <UnitDetailModal
            unit={selectedUnit}
            parentProperty={detailedPropertyData || selectedProperty}
            selectedCompany={selectedCompany}
            onClose={() => setSelectedUnit(null)}
          />
        )}
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: PORTFOLIO PROPERTIES GRID (DEFAULT LIST VIEW)
  // =========================================================================
  return (
    <div key="properties-grid-list" className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 page-anim-book-flip">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl dashboard-header-banner">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              Properties
            </h1>
            {selectedCompany?.name && (
              <span className="px-2.5 py-0.5 rounded text-[10px] font-black uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                {selectedCompany.name}
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-3xl">
            Direct property ownership, contractual rents, tenancy tracking, and mortgage liabilities for {selectedCompany?.legalName || selectedCompany?.name || 'the active portfolio'}.
          </p>
        </div>

        <button
          onClick={handleOpenCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-extrabold shadow-lg shadow-indigo-600/25 transition cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>Add Property</span>
        </button>
      </div>

      {/* Portfolio Summary KPI Bar */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <div className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Properties</span>
            <div className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl lg:text-3xl font-extrabold text-white tracking-tight tabular-nums">
            {summary?.totalProperties || properties.length}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {summary?.occupiedCount || properties.filter((p) => p.status === 'Occupied' || p.tenantName).length} Occupied · {summary?.availableCount || properties.filter((p) => p.status !== 'Occupied' && !p.tenantName).length} Available
          </div>
        </div>

        <div className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Monthly Rent Roll</span>
            <div className="p-1.5 rounded-lg bg-emerald-500/10 text-emerald-400">
              <Receipt className="w-4 h-4" />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl lg:text-3xl font-extrabold text-emerald-400 tracking-tight tabular-nums">
            {formatGBP(summary?.totalContractualRent || properties.reduce((s, p) => s + (p.contractualRent || 0), 0))}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">Contractual monthly income</div>
        </div>

        <div className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Portfolio Valuation</span>
            <div className="p-1.5 rounded-lg bg-sky-500/10 text-sky-400">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl lg:text-3xl font-extrabold text-white tracking-tight tabular-nums">
            {summary?.valuedCount ? formatGBP(summary.totalValuation) : 'Not valued'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {summary ? `${summary.valuedCount || 0} of ${summary.totalBuildings || 0} properties have a real value` : 'Market asset base'}
          </div>
        </div>

        <div className="executive-card rounded-2xl p-4 sm:p-5 relative overflow-hidden">
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider">Mortgage Debt</span>
            <div className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400">
              <Landmark className="w-4 h-4" />
            </div>
          </div>
          <div className="font-display text-xl sm:text-2xl lg:text-3xl font-extrabold text-rose-300 tracking-tight tabular-nums">
            {formatGBP(summary?.totalMortgageDebt || properties.reduce((s, p) => s + (p.totalMortgageDebt || 0), 0))}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {properties.reduce((s, p) => s + (p.activeMortgagesCount || 0), 0)} Linked facilities
          </div>
        </div>
      </div>

      {/* Filters & Portfolio View Switcher Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-1">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by property/unit name, postcode, address..."
              className="w-full bg-slate-900 border border-slate-800 rounded-xl pl-10 pr-4 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <select
            value={tenureFilter}
            onChange={(e) => setTenureFilter(e.target.value)}
            className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-300 focus:outline-none cursor-pointer shrink-0"
          >
            <option value="">All Tenures</option>
            <option value="FREEHOLD">Freehold</option>
            <option value="LEASEHOLD">Leasehold</option>
            <option value="SHARE_OF_FREEHOLD">Share of Freehold</option>
          </select>
        </div>

        {/* View Mode Toggle: All Properties & Units (23) vs Buildings Overview (13) */}
        <div className="inline-flex items-center p-1 bg-slate-900/90 border border-slate-800 rounded-xl self-start sm:self-auto shrink-0 shadow-sm">
          <button
            type="button"
            onClick={() => setPortfolioViewMode('UNITS')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
              portfolioViewMode === 'UNITS'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Display every individual property and lettable unit with its own rent, tenant, and documents"
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>All Properties &amp; Units ({properties.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setPortfolioViewMode('BUILDINGS')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
              portfolioViewMode === 'BUILDINGS'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title="Group units by physical building parcels"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Buildings Overview ({buildings.length})</span>
          </button>
        </div>
      </div>

      {/* Properties Grid */}
      {loading ? (
        <div className="py-20 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="w-5 h-5 animate-spin text-indigo-500" />
          <span className="text-xs">Loading property portfolio...</span>
        </div>
      ) : (portfolioViewMode === 'BUILDINGS' ? buildings : properties).length === 0 ? (
        <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-12 text-center space-y-3">
          <Building2 className="w-10 h-10 text-slate-600 mx-auto" />
          <div className="text-sm font-semibold text-slate-300">
            No properties recorded yet for {selectedCompany?.name || 'this company'}
          </div>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            Get started by adding your first UK residential, commercial, or HMO property under {selectedCompany?.legalName || selectedCompany?.name || 'this portfolio'}.
          </p>
          <button
            onClick={handleOpenCreate}
            className="mt-2 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 text-white text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Property</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {(portfolioViewMode === 'BUILDINGS' ? buildings : properties).map((prop) => {
            const hasMultipleUnits = portfolioViewMode === 'BUILDINGS' && prop.units && prop.units.length > 1;
            const isExpanded = expandedPropertyIds.has(prop._id);
            const unitSummary = hasMultipleUnits ? getUnitTypesSummary(prop.units) : '';
            const isShop = prop.propertyType === 'Shop' || prop.propertyType === 'RETAIL_SHOP' || prop.name?.toLowerCase().includes('shop');
            const PropIcon = isShop ? Store : (prop.isMultiUnitChild ? Home : Building2);

            return (
              <div
                key={prop._id}
                onClick={() => {
                  if (hasMultipleUnits) {
                    togglePropertyExpansion(prop._id);
                  } else {
                    handleOpenDetails(prop);
                  }
                }}
                className={`bg-slate-900/90 hover:bg-slate-850 border ${
                  isExpanded ? 'border-indigo-500/50 ring-1 ring-indigo-500/30' : 'border-slate-800 hover:border-slate-700/80'
                } rounded-2xl p-5 transition cursor-pointer flex flex-col justify-between group shadow-sm hover:shadow-xl`}
              >
                <div>
                  {/* Header & Badges */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-bold text-white group-hover:text-indigo-400 transition truncate flex items-center gap-1.5">
                        <PropIcon className={`w-3.5 h-3.5 shrink-0 ${isShop ? 'text-amber-400' : 'text-indigo-400'}`} />
                        <span className="truncate">{prop.name}</span>
                      </h3>
                      {prop.parentPropertyName && (
                        <div className="text-[11px] text-indigo-300 flex items-center gap-1 mt-0.5">
                          <Building2 className="w-3 h-3 text-indigo-400 shrink-0" />
                          <span className="truncate">Part of {prop.parentPropertyName}</span>
                        </div>
                      )}
                      <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-1">
                        <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="truncate">
                          {prop.addressLine1}
                          {prop.city && !prop.addressLine1?.toLowerCase().includes(prop.city.toLowerCase()) ? `, ${prop.city}` : ''}
                          {prop.postcode ? ` (${prop.postcode})` : ''}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          prop.status === 'Occupied'
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                            : prop.status === 'Active'
                            ? 'bg-sky-500/10 text-sky-400 border-sky-500/20'
                            : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20'
                        }`}
                      >
                        {prop.status || 'Available'}
                      </span>
                      <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border ${
                        isShop
                          ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                      }`}>
                        {prop.propertyType?.replace(/_/g, ' ')}
                      </span>
                      {hasMultipleUnits && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                          {prop.units.length} Units ({unitSummary})
                        </span>
                      )}
                      {prop.isMultiUnitChild && prop.floor && (
                        <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                          Floor: {prop.floor}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Contractual Rent Highlight Box */}
                  <div className="mt-3.5 p-3 rounded-xl bg-slate-950/80 border border-slate-800/80 flex items-center justify-between">
                    <div>
                      <span className="text-[10px] text-slate-500 uppercase tracking-wider block font-semibold">
                        Contractual Rent
                      </span>
                      <div className="text-base font-extrabold text-emerald-400 font-display tabular-nums mt-0.5">
                        {formatGBP(prop.contractualRent || 0)}
                        <span className="text-[11px] font-normal text-slate-400">
                          {' '}/ {prop.rentFrequency === 'ANNUALLY' ? 'yr' : 'mo'}
                        </span>
                      </div>
                    </div>

                    <div className="text-right">
                      {prop.tenantName ? (
                        <div className="max-w-[140px]">
                          <span className="text-[10px] text-slate-500 uppercase tracking-wider block font-semibold">
                            Tenant
                          </span>
                          <span className="text-xs font-semibold text-slate-200 truncate block mt-0.5" title={prop.tenantName}>
                            {prop.tenantName}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-500 italic">{prop.status === 'Occupied' ? 'No lease entered' : 'Vacant / Unlet'}</span>
                      )}
                    </div>
                  </div>

                  {/* Multi-Unit Expander & Child Units Cards */}
                  {hasMultipleUnits && (
                    <div className="mt-3 space-y-2.5">
                      <button
                        type="button"
                        onClick={(e) => togglePropertyExpansion(prop._id, e)}
                        className={`w-full px-3 py-2.5 rounded-xl flex items-center justify-between transition cursor-pointer text-xs font-semibold border ${
                          isExpanded
                            ? 'bg-indigo-600/20 text-indigo-300 border-indigo-500/40 shadow-sm'
                            : 'bg-indigo-500/10 text-indigo-400 hover:bg-indigo-500/15 border-indigo-500/20'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <Layers className="w-4 h-4 text-indigo-400 shrink-0" />
                          <span>{isExpanded ? 'Hide' : 'View'} {prop.units.length} Units ({unitSummary})</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <span className="text-slate-400 font-normal">{isExpanded ? 'Collapse' : 'Click to View'}</span>
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </div>
                      </button>

                      {isExpanded && (
                        <div
                          className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-3"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-between text-xs font-bold text-slate-200 px-0.5">
                            <span className="flex items-center gap-1.5 text-indigo-400">
                              <DoorOpen className="w-4 h-4" />
                              <span>Units inside {prop.name}</span>
                            </span>
                            <span className="text-[10px] text-slate-400 font-normal">
                              {prop.units.length} lettable units
                            </span>
                          </div>

                          <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
                            {prop.units.map((u, uIdx) => {
                              const isShop = u.unitType === 'RETAIL_SHOP' || u.unitName?.toLowerCase().includes('shop');
                              const UnitIcon = isShop ? Store : Home;
                              const monthlyRent = u.contractualRent || u.targetRent || 0;
                              const annualRent = monthlyRent * 12;

                              return (
                                <div
                                  key={u._id || uIdx}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedUnit({ ...u, parentPropertyName: prop.name });
                                  }}
                                  className="bg-slate-900/90 hover:bg-slate-850 border border-slate-800 hover:border-slate-700/80 rounded-xl p-3.5 transition cursor-pointer space-y-3 shadow-sm hover:shadow-md group/unit"
                                >
                                  {/* Unit Header */}
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0 flex-1">
                                      <h4 className="text-xs font-bold text-white group-hover/unit:text-indigo-300 transition truncate flex items-center gap-1.5">
                                        <UnitIcon className={`w-3.5 h-3.5 shrink-0 ${isShop ? 'text-amber-400' : 'text-indigo-400'}`} />
                                        <span className="truncate">{u.unitName}</span>
                                      </h4>
                                      <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                                        <span>Floor: {u.floor || 'Ground'}</span>
                                        {u.floorAreaSqFt > 0 && <span>• {u.floorAreaSqFt} sq ft</span>}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                                        isShop
                                          ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                          : 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30'
                                      }`}>
                                        {isShop ? 'Shop' : 'Flat'}
                                      </span>
                                      <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                                        u.status === 'OCCUPIED'
                                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                                          : 'bg-slate-800 text-slate-400 border-slate-700'
                                      }`}>
                                        {u.status || 'AVAILABLE'}
                                      </span>
                                    </div>
                                  </div>

                                  {/* Contractual Rent Highlight Box */}
                                  <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800/80 flex items-center justify-between">
                                    <div>
                                      <span className="text-[9px] text-slate-500 uppercase tracking-wider block font-semibold">
                                        Contractual Rent
                                      </span>
                                      <div className="text-sm font-extrabold text-emerald-400 font-display tabular-nums mt-0.5">
                                        {formatGBP(monthlyRent)}
                                        <span className="text-[10px] font-normal text-slate-400"> / mo</span>
                                      </div>
                                      <span className="text-[9px] text-slate-500 tabular-nums">
                                        {formatGBP(annualRent)} / yr
                                      </span>
                                    </div>

                                    <div className="text-right max-w-[140px]">
                                      <span className="text-[9px] text-slate-500 uppercase tracking-wider block font-semibold">
                                        Tenant
                                      </span>
                                      {u.tenantName ? (
                                        <div>
                                          <span className="text-xs font-semibold text-slate-200 truncate block mt-0.5" title={u.tenantName}>
                                            {u.tenantName}
                                          </span>
                                          {u.tenantPhone && (
                                            <span className="text-[10px] text-slate-400 truncate block">
                                              {u.tenantPhone}
                                            </span>
                                          )}
                                        </div>
                                      ) : (
                                        <span className="text-[11px] text-slate-500 italic">Vacant / Unlet</span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Unit Actions */}
                                  <div className="flex items-center justify-between pt-1 text-[11px]">
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedUnit({ ...u, parentPropertyName: prop.name });
                                      }}
                                      className="text-slate-300 hover:text-white flex items-center gap-1 font-medium px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 transition"
                                    >
                                      <Eye className="w-3 h-3 text-indigo-400" />
                                      <span>Unit Details</span>
                                    </button>

                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const compSlug = selectedCompany?.slug || 'old-street';
                                          window.location.href = `/company/${compSlug}/ledger?type=PROPERTY&entityId=${u._id}`;
                                        }}
                                        className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/20 hover:bg-indigo-500/20 transition font-medium"
                                        title="View unit's individual ledger"
                                      >
                                        <FileText className="w-3 h-3" />
                                        <span>Ledger</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const compSlug = selectedCompany?.slug || 'old-street';
                                          window.location.href = `/company/${compSlug}/rent`;
                                        }}
                                        className="text-emerald-400 hover:text-emerald-300 flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/20 transition font-medium"
                                        title="Manage rent collection for unit"
                                      >
                                        <Receipt className="w-3 h-3" />
                                        <span>Rent</span>
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Valuation & Debt Grid */}
                  <div className="grid grid-cols-2 gap-2 mt-3 pt-3 border-t border-slate-800/80 text-xs">
                    <div>
                      <div className="text-[10px] text-slate-500 uppercase tracking-wider">Asset Value</div>
                      <div className="text-xs font-bold text-slate-200 mt-0.5 tabular-nums">
                        {formatValue(prop.valuation)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 uppercase tracking-wider">Mortgage Debt</div>
                      <div className={`text-xs font-bold mt-0.5 tabular-nums ${prop.totalMortgageDebt > 0 ? 'text-rose-300' : 'text-slate-400'}`}>
                        {prop.totalMortgageDebt > 0 ? formatGBP(prop.totalMortgageDebt) : prop.activeMortgagesCount > 0 ? 'Balance not entered' : 'Unencumbered'}
                      </div>
                    </div>
                  </div>

                  {/* Additional Info Badges */}
                  <div className="mt-3 flex items-center gap-2 text-[10px] flex-wrap">
                    {prop.tenure && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                        {prop.tenure.replace('_', ' ')}
                      </span>
                    )}
                    {prop.compliance?.epcRating && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                        EPC: <span className="font-bold text-indigo-400">{prop.compliance.epcRating}</span>
                      </span>
                    )}
                    {prop.activeMortgagesCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                        {prop.activeMortgagesCount} {prop.activeMortgagesCount === 1 ? 'Mortgage' : 'Mortgages'}
                      </span>
                    )}
                  </div>
                </div>

                {/* Action row */}
                <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => handleOpenEdit(prop, e)}
                      className="text-slate-400 hover:text-white transition cursor-pointer text-[11px] py-1 px-1.5 rounded hover:bg-slate-800"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        window.location.href = `/company/${compSlug}/ledger?type=PROPERTY&entityId=${prop._id}`;
                      }}
                      className="text-indigo-400 hover:text-indigo-300 flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/10 border border-indigo-500/20 hover:bg-indigo-500/20 transition text-[10px] font-semibold"
                      title="Open Ledger"
                    >
                      <FileText className="w-3 h-3" />
                      <span>Ledger</span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        window.location.href = `/company/${compSlug}/rent`;
                      }}
                      className="text-emerald-400 hover:text-emerald-300 flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 hover:bg-emerald-500/20 transition text-[10px] font-semibold"
                      title="Collect Rent"
                    >
                      <Receipt className="w-3 h-3" />
                      <span>Rent</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => handleOpenDetails(prop, e)}
                    className="text-indigo-400 hover:text-indigo-300 group-hover:translate-x-0.5 transition flex items-center gap-1 text-[11px] font-semibold cursor-pointer py-1 px-2 rounded-lg hover:bg-indigo-500/10 shrink-0"
                  >
                    <span>Open Dashboard</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Property Modal */}
      {showModal && renderEditModal()}

      {/* Modal for individual unit particulars */}
      {selectedUnit && (
        <UnitDetailModal
          unit={selectedUnit}
          parentProperty={properties.find((p) => p._id === selectedUnit.propertyId)}
          selectedCompany={selectedCompany}
          onClose={() => setSelectedUnit(null)}
        />
      )}
    </div>
  );

  // Helper function to render modal in both views
  function renderEditModal() {
    const isLeaseProperty =
      formData.tenure === 'LEASEHOLD' || formData.tenure === 'SHARE_OF_FREEHOLD';

    return (
      <ModalPortal isOpen={showModal} onClose={() => setShowModal(false)}>
        <div
          className={`bg-slate-900 border border-slate-700/80 rounded-2xl w-full ${
            isLeaseProperty ? 'max-w-4xl' : 'max-w-2xl'
          } max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150 transition-all`}
        >
          {/* Sticky Header */}
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-slate-900 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-xl bg-indigo-500/15 text-indigo-400">
                <Building2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-bold text-white">
                  {editingProperty ? 'Edit Property Particulars' : 'Add New Property'}
                </h2>
                <p className="text-[11px] text-slate-400">
                  {editingProperty ? `Updating: ${editingProperty.name}` : 'Register a new property asset into the company portfolio'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Form Body */}
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto flex flex-col min-h-0">
            <div className="p-5 sm:p-6 space-y-4 text-xs flex-1 custom-scrollbar">
              {formError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs">
                  {formError}
                </div>
              )}

              {/* Property Category Selector: Simple Property vs Lease Property */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setFormData({ ...formData, tenure: 'FREEHOLD' })}
                  className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                    !isLeaseProperty
                      ? 'bg-indigo-600/15 border-indigo-500 text-white shadow-sm'
                      : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs">Simple Property</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 font-semibold">
                      Freehold
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Standard property setup with rent, address, valuation &amp; compliance.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setFormData({
                      ...formData,
                      tenure: isLeaseProperty ? formData.tenure : 'LEASEHOLD',
                    })
                  }
                  className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                    isLeaseProperty
                      ? 'bg-indigo-600/15 border-indigo-500 text-white shadow-sm'
                      : 'bg-slate-950/70 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-xs">Lease Property</span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-semibold">
                      Leasehold Form
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Opens the full 9-section Leasehold Property Information Record Form.
                  </p>
                </button>
              </div>

              {/* Section 1: Property Identity & Type */}
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                  1. Property Particulars &amp; Ownership
                </div>
                <div>
                  <label className="block text-slate-300 font-medium mb-1">
                    Property Name / Title <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="e.g. Flat 4, 304 Brixton Road"
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Property Type</label>
                    <select
                      value={formData.propertyType}
                      onChange={(e) => setFormData({ ...formData, propertyType: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    >
                      <option value="Residential">Residential</option>
                      <option value="Commercial">Commercial</option>
                      <option value="Shop">Shop / Retail</option>
                      <option value="Flat">Flat / Apartment</option>
                      <option value="FLAT_APARTMENT">Flat (AST)</option>
                      <option value="RESIDENTIAL_TERRACED">Terraced House</option>
                      <option value="RESIDENTIAL_SEMI_DETACHED">Semi-Detached House</option>
                      <option value="RESIDENTIAL_DETACHED">Detached House</option>
                      <option value="COMMERCIAL_RETAIL">Commercial Retail</option>
                      <option value="COMMERCIAL_OFFICE">Office Building</option>
                      <option value="HMO">HMO (Multi Occupancy)</option>
                      <option value="MIXED_USE">Mixed Use</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Tenure</label>
                    <select
                      value={formData.tenure}
                      onChange={(e) => setFormData({ ...formData, tenure: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    >
                      <option value="FREEHOLD">Freehold</option>
                      <option value="LEASEHOLD">Leasehold</option>
                      <option value="SHARE_OF_FREEHOLD">Share of Freehold</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Ownership Entity</label>
                    <input
                      type="text"
                      value={formData.ownershipEntity}
                      onChange={(e) => setFormData({ ...formData, ownershipEntity: e.target.value })}
                      placeholder="e.g. Suavida Properties Ltd"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Direct Contractual Rent & Tenancy */}
              <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800/80 space-y-3">
                <div className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                  2. Direct Contractual Rent &amp; Tenancy
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Contractual Rent (£)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={formData.contractualRent}
                      onChange={(e) => setFormData({ ...formData, contractualRent: e.target.value })}
                      placeholder="e.g. 1550.00"
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 font-semibold focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Rent Frequency</label>
                    <select
                      value={formData.rentFrequency}
                      onChange={(e) => setFormData({ ...formData, rentFrequency: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    >
                      <option value="MONTHLY">Monthly</option>
                      <option value="WEEKLY">Weekly</option>
                      <option value="QUARTERLY">Quarterly</option>
                      <option value="ANNUALLY">Annually</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Tenancy Status</label>
                    <select
                      value={formData.status}
                      onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    >
                      <option value="Available">Available (Vacant)</option>
                      <option value="Occupied">Occupied (Tenanted)</option>
                      <option value="Active">Active Asset</option>
                      <option value="Under Offer">Under Offer</option>
                      <option value="Maintenance">Under Maintenance</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Tenant Name (if let)</label>
                    <input
                      type="text"
                      value={formData.tenantName}
                      onChange={(e) => setFormData({ ...formData, tenantName: e.target.value })}
                      placeholder="e.g. John Doe"
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>
              </div>

              {/* Section 3: UK Location & Postal Address */}
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                  3. Location &amp; Address
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Address Line 1</label>
                    <input
                      type="text"
                      value={formData.addressLine1}
                      onChange={(e) => setFormData({ ...formData, addressLine1: e.target.value })}
                      placeholder="e.g. 14 High Street"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Address Line 2 (Optional)</label>
                    <input
                      type="text"
                      value={formData.addressLine2}
                      onChange={(e) => setFormData({ ...formData, addressLine2: e.target.value })}
                      placeholder="e.g. Flat B"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">City / Town</label>
                    <input
                      type="text"
                      value={formData.city}
                      onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                      placeholder="London"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">UK Postcode</label>
                    <input
                      type="text"
                      value={formData.postcode}
                      onChange={(e) => setFormData({ ...formData, postcode: e.target.value })}
                      placeholder="e.g. SW1A 1AA"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 uppercase focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>
              </div>

              {/* Section 4: Valuation & Statutory Expiries */}
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider">
                  4. Valuation &amp; Statutory Compliance
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Purchase Price (£)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={formData.purchasePrice}
                      onChange={(e) => setFormData({ ...formData, purchasePrice: e.target.value })}
                      placeholder="250000"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Current Valuation (£)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={formData.currentValuation}
                      onChange={(e) => setFormData({ ...formData, currentValuation: e.target.value })}
                      placeholder="280000"
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                    />
                    {Number(formData.currentValuation) > 0 && Number(formData.currentValuation) < Number(formData.contractualRent || 0) * (formData.rentFrequency === 'ANNUALLY' ? 1 : 12) && (
                      <p className="mt-1 text-[11px] font-semibold text-amber-500">This is less than one year of rent. Enter what the property is worth, not its rent.</p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">EPC Rating</label>
                    <select
                      value={formData.epcRating}
                      onChange={(e) => setFormData({ ...formData, epcRating: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    >
                      <option value="A">A</option>
                      <option value="B">B</option>
                      <option value="C">C</option>
                      <option value="D">D</option>
                      <option value="E">E</option>
                      <option value="F">F</option>
                      <option value="G">G</option>
                      <option value="PENDING">Pending</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Gas Safety Expiry</label>
                    <input
                      type="date"
                      value={formData.gasSafetyExpiryDate}
                      onChange={(e) => setFormData({ ...formData, gasSafetyExpiryDate: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">EICR Expiry</label>
                    <input
                      type="date"
                      value={formData.eicrExpiryDate}
                      onChange={(e) => setFormData({ ...formData, eicrExpiryDate: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none cursor-pointer"
                    />
                  </div>
                </div>
              </div>

              {/* Section 5: Notes */}
              <div>
                <label className="block text-slate-300 font-medium mb-1">Notes / Description</label>
                <textarea
                  rows={2}
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  placeholder="Any special property notes, access codes, or reminders..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Section 6: Full Leasehold Property Information Record Form (when Lease Property is selected) */}
              {isLeaseProperty && (
                <LeaseholdRecordForm
                  value={formData.leaseholdRecord}
                  onChange={(nextLeasehold) =>
                    setFormData({ ...formData, leaseholdRecord: nextLeasehold })
                  }
                />
              )}
            </div>

            {/* Sticky Footer */}
            <div className="px-5 py-3.5 bg-slate-950 border-t border-slate-800 flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-lg shadow-indigo-600/25 transition flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{editingProperty ? 'Save Changes' : 'Create Property'}</span>
              </button>
            </div>
          </form>
        </div>
      </ModalPortal>
    );
  }
}

export default PropertiesPage;
