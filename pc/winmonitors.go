package main

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The monitors Windows shows a desktop on, with the names it knows them by (QueryDisplayConfig) and where they stand,
// in real pixels and turned as they are (EnumDisplaySettingsEx).

var (
	getDisplayConfigBufferSizes = user32x.NewProc("GetDisplayConfigBufferSizes")
	queryDisplayConfig          = user32x.NewProc("QueryDisplayConfig")
	displayConfigGetDeviceInfo  = user32x.NewProc("DisplayConfigGetDeviceInfo")
	enumDisplaySettingsEx       = user32x.NewProc("EnumDisplaySettingsExW")
)

type dcPath struct { // DISPLAYCONFIG_PATH_INFO
	SrcAdapter                 windows.LUID
	SrcID, SrcMode, SrcFlags   uint32
	DstAdapter                 windows.LUID
	DstID, DstMode             uint32
	Tech, Rotation, Scaling    uint32
	HzNum, HzDen, ScanLine     uint32
	Available, DstFlags, Flags uint32
}

type dcMode struct { // DISPLAYCONFIG_MODE_INFO (not read: its size is what matters)
	_ [16]uint32
}

type dcHeader struct { // DISPLAYCONFIG_DEVICE_INFO_HEADER
	Type, Size uint32
	Adapter    windows.LUID
	ID         uint32
}

type dcSource struct { // DISPLAYCONFIG_SOURCE_DEVICE_NAME
	dcHeader
	Name [32]uint16
}

type dcTarget struct { // DISPLAYCONFIG_TARGET_DEVICE_NAME
	dcHeader
	Flags, Tech    uint32
	Maker, Product uint16
	Connector      uint32
	Friendly       [64]uint16
	Path           [128]uint16
}

type devMode struct { // DEVMODEW, the display's half of its union
	Name                     [32]uint16
	SpecVersion, DriverVer   uint16
	Size, Extra              uint16
	Fields                   uint32
	X, Y                     int32
	Orientation, FixedOutput uint32
	_                        [5]int16
	Form                     [32]uint16
	LogPixels                uint16
	Bits, W, H, Flags, Hz    uint32
	_                        [8]uint32
}

const (
	qdcActive      = 2
	dcGetSource    = 1
	dcGetTarget    = 2
	techInternal   = 0x80000000
	techEmbeddedDP = 11
	currentMode    = 0xFFFFFFFF
)

func liveMonitors() ([]winMonitor, error) {
	var paths []dcPath
	for try := 0; ; try++ { // (the layout can change between the two calls)
		var np, nm uint32
		if r, _, _ := getDisplayConfigBufferSizes.Call(qdcActive, uintptr(unsafe.Pointer(&np)), uintptr(unsafe.Pointer(&nm))); r != 0 {
			return nil, fmt.Errorf("Windows didn’t list the monitors (%d)", r)
		}
		if np == 0 || nm == 0 {
			return nil, nil
		}
		paths = make([]dcPath, np)
		modes := make([]dcMode, nm)
		r, _, _ := queryDisplayConfig.Call(qdcActive, uintptr(unsafe.Pointer(&np)), uintptr(unsafe.Pointer(&paths[0])), uintptr(unsafe.Pointer(&nm)), uintptr(unsafe.Pointer(&modes[0])), 0)
		if r == 0 {
			paths = paths[:np]
			break
		}
		if r != uintptr(windows.ERROR_INSUFFICIENT_BUFFER) || try > 3 {
			return nil, fmt.Errorf("Windows didn’t list the monitors (%d)", r)
		}
	}
	var out []winMonitor
	seen := map[string]bool{}
	for _, p := range paths {
		src := dcSource{dcHeader: dcHeader{Type: dcGetSource, Adapter: p.SrcAdapter, ID: p.SrcID}}
		src.Size = uint32(unsafe.Sizeof(src))
		if r, _, _ := displayConfigGetDeviceInfo.Call(uintptr(unsafe.Pointer(&src))); r != 0 {
			continue
		}
		m := winMonitor{Display: windows.UTF16ToString(src.Name[:])}
		if seen[m.Display] { // two showing the same picture: the first stands for both
			continue
		}
		dst := dcTarget{dcHeader: dcHeader{Type: dcGetTarget, Adapter: p.DstAdapter, ID: p.DstID}}
		dst.Size = uint32(unsafe.Sizeof(dst))
		if r, _, _ := displayConfigGetDeviceInfo.Call(uintptr(unsafe.Pointer(&dst))); r == 0 {
			m.Friendly = windows.UTF16ToString(dst.Friendly[:])
		}
		m.BuiltIn = p.Tech == techInternal || p.Tech == techEmbeddedDP
		var dm devMode
		dm.Size = uint16(unsafe.Sizeof(dm))
		if r, _, _ := enumDisplaySettingsEx.Call(uintptr(unsafe.Pointer(&src.Name[0])), currentMode, uintptr(unsafe.Pointer(&dm)), 0); r == 0 || dm.W == 0 {
			continue
		}
		m.X, m.Y, m.W, m.H = int(dm.X), int(dm.Y), int(dm.W), int(dm.H)
		m.Main = m.X == 0 && m.Y == 0 // (Windows measures from the main one's corner)
		seen[m.Display] = true
		out = append(out, m)
	}
	return out, nil
}
