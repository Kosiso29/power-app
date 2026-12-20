import { createHmac } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { DEVICE_API_URL } from "@/app/config/api";
import { ID_TOKEN_COOKIE } from "../../auth/cognito";

export const runtime = "nodejs";

type DeviceRecord = { device_id?: string } | string | number;

function getDevices(responseData: unknown): DeviceRecord[] {
    let data = responseData as any;

    if (data?.body) {
        data = typeof data.body === "string" ? JSON.parse(data.body) : data.body;
    }

    return Array.isArray(data) ? data : data?.devices || data?.items || [];
}

function getDeviceId(device: DeviceRecord) {
    return typeof device === "object" ? device.device_id : String(device);
}

function getSubject(idToken: string) {
    try {
        const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
        return typeof payload.sub === "string" ? payload.sub : "";
    } catch {
        return "";
    }
}

export async function POST(request: NextRequest) {
    const idToken = request.cookies.get(ID_TOKEN_COOKIE)?.value;
    const ticketSecret = process.env.REALTIME_TICKET_SECRET;

    if (!idToken) {
        return NextResponse.json({ message: "Session expired. Please sign in again." }, { status: 401 });
    }
    if (!ticketSecret) {
        return NextResponse.json({ message: "Real-time updates are not configured." }, { status: 503 });
    }

    try {
        const body = await request.json();
        const deviceId = typeof body?.device_id === "string" ? body.device_id.trim() : "";

        if (!deviceId || deviceId.length > 128 || !/^[A-Za-z0-9:_-]+$/.test(deviceId)) {
            return NextResponse.json({ message: "Enter a valid Device ID." }, { status: 400 });
        }

        const devicesResponse = await fetch(`${DEVICE_API_URL.replace(/\/$/, "")}/devices`, {
            headers: { Authorization: idToken },
            cache: "no-store",
        });
        const devicesBody = await devicesResponse.text();

        if (!devicesResponse.ok) {
            return new NextResponse(devicesBody || JSON.stringify({ message: "Unable to verify device access." }), {
                status: devicesResponse.status,
                headers: { "Content-Type": devicesResponse.headers.get("content-type") || "application/json" },
            });
        }

        const devicesData = devicesBody ? JSON.parse(devicesBody) : [];
        const ownsDevice = getDevices(devicesData).some(device => getDeviceId(device) === deviceId);
        const userSub = getSubject(idToken);

        if (!ownsDevice || !userSub) {
            return NextResponse.json({ message: "You do not have access to this device." }, { status: 403 });
        }

        const payload = Buffer.from(JSON.stringify({
            sub: userSub,
            device_id: deviceId,
            exp: Math.floor(Date.now() / 1000) + 60,
        })).toString("base64url");
        const signature = createHmac("sha256", ticketSecret).update(payload).digest("base64url");

        return NextResponse.json(
            { ticket: `${payload}.${signature}` },
            { headers: { "Cache-Control": "no-store" } },
        );
    } catch {
        return NextResponse.json({ message: "Unable to create a real-time connection ticket." }, { status: 502 });
    }
}
