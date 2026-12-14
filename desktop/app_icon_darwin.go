//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework ImageIO -framework CoreGraphics

#include <stdlib.h>
#include <string.h>
#import <Cocoa/Cocoa.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>

static int batonSetApplicationIcon(const void *bytes, size_t length) {
    if (bytes == NULL || length == 0) {
        return 0;
    }
    @autoreleasepool {
        // 同步在调用线程拷贝字节到独立 NSData 并校验解码，再交给主线程应用，彻底避免 UAF 与死锁。
        NSData *data = [NSData dataWithBytes:bytes length:length];
        if (data == nil) {
            return 0;
        }
        NSImage *probe = [[NSImage alloc] initWithData:data];
        if (probe == nil) {
            return 0;
        }
        if ([NSThread isMainThread]) {
            NSApplication *app = [NSApplication sharedApplication];
            if (app != nil) {
                [app setApplicationIconImage:probe];
            }
            [probe release];
            return 1;
        }
        // 在 block 内接管 probe 所有权并在主线程释放，保证生命周期完整且不泄漏。
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool {
                NSApplication *app = [NSApplication sharedApplication];
                if (app != nil) {
                    [app setApplicationIconImage:probe];
                }
                [probe release];
            }
        });
        return 1;
    }
}

static void batonShowStandardAboutPanel(void) {
    void (^showBlock)(void) = ^{
        @autoreleasepool {
            NSApplication *app = [NSApplication sharedApplication];
            if (app != nil) {
                [app orderFrontStandardAboutPanel:nil];
                [app activateIgnoringOtherApps:YES];
            }
        }
    };
    if ([NSThread isMainThread]) {
        showBlock();
    } else {
        dispatch_async(dispatch_get_main_queue(), showBlock);
    }
}

// 返回值: 0 成功, -1 解码失败, -2 尺寸超限
static int batonDecodeImageRGBA(
    const void *bytes,
    size_t length,
    int minDim,
    int maxDim,
    long long maxPixels,
    int *outWidth,
    int *outHeight,
    unsigned char **outRGBA
) {
    if (bytes == NULL || length == 0 || outWidth == NULL || outHeight == NULL || outRGBA == NULL) {
        return -1;
    }
    *outWidth = 0;
    *outHeight = 0;
    *outRGBA = NULL;

    CFDataRef cfData = CFDataCreate(kCFAllocatorDefault, (const UInt8 *)bytes, (CFIndex)length);
    if (cfData == NULL) {
        return -1;
    }
    CGImageSourceRef source = CGImageSourceCreateWithData(cfData, NULL);
    CFRelease(cfData);
    if (source == NULL) {
        return -1;
    }
    if (CGImageSourceGetCount(source) < 1) {
        CFRelease(source);
        return -1;
    }

    CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(source, 0, NULL);
    if (props != NULL) {
        CFNumberRef pw = (CFNumberRef)CFDictionaryGetValue(props, kCGImagePropertyPixelWidth);
        CFNumberRef ph = (CFNumberRef)CFDictionaryGetValue(props, kCGImagePropertyPixelHeight);
        int w = 0, h = 0;
        if (pw != NULL) CFNumberGetValue(pw, kCFNumberIntType, &w);
        if (ph != NULL) CFNumberGetValue(ph, kCFNumberIntType, &h);
        CFRelease(props);
        if (w > 0 && h > 0) {
            if (w < minDim || h < minDim || w > maxDim || h > maxDim || (long long)w * (long long)h > maxPixels) {
                CFRelease(source);
                return -2;
            }
        }
    }

    CGImageRef cgImg = CGImageSourceCreateImageAtIndex(source, 0, NULL);
    CFRelease(source);
    if (cgImg == NULL) {
        return -1;
    }
    size_t w = CGImageGetWidth(cgImg);
    size_t h = CGImageGetHeight(cgImg);
    if (w < (size_t)minDim || h < (size_t)minDim || w > (size_t)maxDim || h > (size_t)maxDim ||
        (long long)w * (long long)h > maxPixels) {
        CGImageRelease(cgImg);
        return -2;
    }

    size_t stride = w * 4;
    size_t total = stride * h;
    unsigned char *buf = (unsigned char *)calloc(1, total);
    if (buf == NULL) {
        CGImageRelease(cgImg);
        return -1;
    }

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
    if (cs == NULL) {
        free(buf);
        CGImageRelease(cgImg);
        return -1;
    }
    CGContextRef ctx = CGBitmapContextCreate(
        buf,
        w,
        h,
        8,
        stride,
        cs,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
    );
    CGColorSpaceRelease(cs);
    if (ctx == NULL) {
        free(buf);
        CGImageRelease(cgImg);
        return -1;
    }
    CGContextClearRect(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h));
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), cgImg);
    CGContextRelease(ctx);
    CGImageRelease(cgImg);

    *outWidth = (int)w;
    *outHeight = (int)h;
    *outRGBA = buf;
    return 0;
}
*/
import "C"

import (
	"errors"
	"image"
	"unsafe"
)

func platformIconCapabilities() appIconCapabilities {
	return appIconCapabilities{
		Platform:                "darwin",
		SupportsRuntimeDockIcon: true,
		BundleIconReadOnly:      true,
		PlatformNotice:          "已应用至程序坞、切换器、关于窗口与顶栏并重启保留；不改动应用包，未运行时访达显示默认原图。",
	}
}

func applyPlatformAppIcon(pngBytes []byte) error {
	if len(pngBytes) == 0 {
		return errors.New("empty-icon-bytes")
	}
	ok := C.batonSetApplicationIcon(unsafe.Pointer(&pngBytes[0]), C.size_t(len(pngBytes)))
	if ok == 0 {
		return errors.New("apply-icon-failed")
	}
	return nil
}

func showStandardAboutPanel() {
	C.batonShowStandardAboutPanel()
}

// decodeImagePlatform 通过 macOS ImageIO + CoreGraphics 原生解码 WebP / TIFF / ICNS / BMP 等图片并保留透明通道。
func decodeImagePlatform(raw []byte) (*image.NRGBA, string) {
	if len(raw) == 0 {
		return nil, errCodeIconInvalidFormat
	}
	var w, h C.int
	var buf *C.uchar
	rc := C.batonDecodeImageRGBA(
		unsafe.Pointer(&raw[0]),
		C.size_t(len(raw)),
		C.int(minCustomIconDimension),
		C.int(maxCustomIconDimension),
		C.longlong(maxCustomIconPixels),
		&w,
		&h,
		&buf,
	)
	if buf != nil {
		defer C.free(unsafe.Pointer(buf))
	}
	switch rc {
	case -2:
		return nil, errCodeIconInvalidDimensions
	case 0:
		// ok
	default:
		return nil, errCodeIconDecodeFailed
	}

	width, height := int(w), int(h)
	if dimErr := validateIconDimensions(width, height); dimErr != "" {
		return nil, dimErr
	}
	total := width * height * 4
	src := unsafe.Slice((*byte)(unsafe.Pointer(buf)), total)
	dst := image.NewNRGBA(image.Rect(0, 0, width, height))
	// CoreGraphics 输出为预乘 RGBA，反预乘还原为精确的 NRGBA，完整保留透明通道。
	for i := 0; i < total; i += 4 {
		a := src[i+3]
		if a == 0 {
			continue
		}
		if a == 255 {
			dst.Pix[i] = src[i]
			dst.Pix[i+1] = src[i+1]
			dst.Pix[i+2] = src[i+2]
			dst.Pix[i+3] = 255
			continue
		}
		af := float64(a)
		dst.Pix[i] = clampByte(float64(src[i]) * 255.0 / af)
		dst.Pix[i+1] = clampByte(float64(src[i+1]) * 255.0 / af)
		dst.Pix[i+2] = clampByte(float64(src[i+2]) * 255.0 / af)
		dst.Pix[i+3] = a
	}
	return dst, ""
}
