#!/usr/bin/env python3
"""Shared attendance-percentage helpers for the Python report/export scripts.

Single source of truth matching the frontend (`frontend/src/utils/attendanceMath.js`):

    Attendance % = Present Days / Applicable Working Days * 100
    Applicable Working Days = Scheduled Working Days - Applicable Holidays

Rules:
  - Scheduled working days exclude Sundays and the 1st/3rd Saturday of each
    month (and any optional bank-holiday dates supplied by the caller).
  - GLOBAL holidays apply to every trade. TRADE holidays apply only to students
    whose trade is listed in ``tradeIds`` (case-insensitive). A legacy TRADE
    holiday without ``tradeIds`` behaves like GLOBAL, matching the backend.
  - Days outside the selected range and future days (after ``today``) are never
    counted. A holiday landing on an automatic off day is not subtracted twice
    because every calendar day is classified once.
  - Present counts 1, Half Day counts 0.5, Late and Absent count 0. Late stays
    in the working-day denominator but is not credited as a present day.
  - Multiple records for the same student/day are aggregated once using the
    priority PRESENT > LATE > HALF_DAY > ABSENT (no double counting).
  - A zero denominator yields 0.0 (never NaN/Infinity). Percentages are rounded
    half-up to one decimal place, matching the frontend Math.round.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timedelta

STATUS_PRIORITY = {
    "PRESENT": 4,
    "LATE": 3,
    "HALF_DAY": 2,
    "ABSENT": 1,
}


def norm_trade(value) -> str:
    return str(value or "").strip().upper()


def parse_iso_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and len(value) >= 10:
        try:
            return datetime.strptime(value[:10], "%Y-%m-%d").date()
        except ValueError:
            return None
    return None


def normalize_holidays(raw) -> list[dict]:
    """Normalize a listHolidays response (or raw list) to a canonical list."""
    if isinstance(raw, dict):
        raw = raw.get("holidays") or raw.get("data") or []
    if not isinstance(raw, list):
        return []
    out: list[dict] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        day = parse_iso_date(entry.get("date"))
        if day is None:
            continue
        scope = (
            "TRADE"
            if str(entry.get("scope") or "GLOBAL").strip().upper() == "TRADE"
            else "GLOBAL"
        )
        raw_ids = entry.get("tradeIds")
        if not isinstance(raw_ids, list):
            raw_ids = [entry.get("tradeId")] if entry.get("tradeId") else []
        trade_ids = sorted({norm_trade(t) for t in raw_ids if norm_trade(t)})
        out.append(
            {
                "date": day,
                "title": str(entry.get("title") or entry.get("name") or "College holiday"),
                "scope": scope,
                "tradeIds": trade_ids,
            }
        )
    return out


def is_holiday_applicable(holiday, trade_id="") -> bool:
    if isinstance(holiday, str):
        return True
    if not isinstance(holiday, dict):
        return False
    if str(holiday.get("scope") or "GLOBAL").strip().upper() != "TRADE":
        return True
    raw_ids = holiday.get("tradeIds")
    if not isinstance(raw_ids, list):
        raw_ids = [holiday.get("tradeId")] if holiday.get("tradeId") else []
    ids = {norm_trade(t) for t in raw_ids if norm_trade(t)}
    if not ids:
        return True
    my_trade = norm_trade(trade_id)
    return bool(my_trade and my_trade in ids)


def is_fixed_saturday(day: date) -> bool:
    return day.weekday() == 5 and (1 <= day.day <= 7 or 15 <= day.day <= 21)


def is_scheduled_working_day(day: date, bank_holidays=None) -> bool:
    if day.weekday() == 6 or is_fixed_saturday(day):
        return False
    if bank_holidays and day in bank_holidays:
        return False
    return True


def _normalize_bank_dates(bank_holidays) -> set[date]:
    if not bank_holidays:
        return set()
    if isinstance(bank_holidays, dict):
        bank_holidays = bank_holidays.get("holidays") or bank_holidays.get("data") or []
    dates: set[date] = set()
    for entry in bank_holidays:
        value = entry.get("date") if isinstance(entry, dict) else entry
        parsed = parse_iso_date(value)
        if parsed is not None:
            dates.add(parsed)
    return dates


def is_working_day_for(
    day: date,
    holidays=None,
    trade_id="",
    bank_holidays=None,
) -> bool:
    bank_dates = _normalize_bank_dates(bank_holidays)
    if not is_scheduled_working_day(day, bank_dates):
        return False
    for holiday in normalize_holidays(holidays):
        if holiday["date"] == day and is_holiday_applicable(holiday, trade_id):
            return False
    return True


def applicable_working_days(
    start: date | None,
    end: date | None,
    holidays=None,
    trade_id="",
    *,
    today: date | None = None,
    bank_holidays=None,
) -> int:
    """Elapsed applicable working days in [start, end] for one trade."""
    if start is None or end is None or start > end:
        return 0
    cutoff = today or date.today()
    if end > cutoff:
        end = cutoff
    if start > end:
        return 0
    normalized = normalize_holidays(holidays)
    bank_dates = _normalize_bank_dates(bank_holidays)
    applicable_by_date: dict[date, bool] = {}
    for holiday in normalized:
        if holiday["date"] in applicable_by_date:
            applicable_by_date[holiday["date"]] = (
                applicable_by_date[holiday["date"]]
                or is_holiday_applicable(holiday, trade_id)
            )
        else:
            applicable_by_date[holiday["date"]] = is_holiday_applicable(holiday, trade_id)
    count = 0
    cursor = start
    while cursor <= end:
        if is_scheduled_working_day(cursor, bank_dates) and not applicable_by_date.get(
            cursor, False
        ):
            count += 1
        cursor += timedelta(days=1)
    return count


def aggregate_status_by_date(records) -> dict[date, str]:
    """One winning status per calendar date, de-duplicating same-day records."""
    by_date: dict[date, tuple[str, int]] = {}
    for record in records or []:
        if not isinstance(record, dict):
            continue
        day = parse_iso_date(record.get("date"))
        if day is None:
            continue
        status = str(record.get("status") or "").strip().upper()
        if not status:
            continue
        priority = STATUS_PRIORITY.get(status, 0)
        existing = by_date.get(day)
        if existing is None or priority > existing[1]:
            by_date[day] = (status, priority)
    return {day: status for day, (status, _priority) in by_date.items()}


def status_counts_from_days(status_by_date: dict[date, str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for status in status_by_date.values():
        counts[status] = counts.get(status, 0) + 1
    return counts


def round_half_up_1(value: float) -> float:
    return math.floor(value * 10 + 0.5) / 10


def attendance_percent(present: int, half_day: int, working_days: int) -> float:
    """(Present + 0.5 * Half Day) / Applicable Working Days * 100, 1 decimal."""
    if not working_days or working_days <= 0:
        return 0.0
    present_days = (present or 0) + 0.5 * (half_day or 0)
    return round_half_up_1(present_days / working_days * 100)


def date_bounds_from_records(records) -> tuple[date | None, date | None]:
    dates = sorted(
        d for d in (parse_iso_date(r.get("date")) for r in (records or []) if isinstance(r, dict)) if d
    )
    if not dates:
        return None, None
    return dates[0], dates[-1]
