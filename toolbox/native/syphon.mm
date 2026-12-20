// Syphon for Toolbox: publishes and receives frames as plain RGBA bytes, through Node-API.
// Only Syphon's own surface handling is used (see native/Syphon), so there is no OpenGL or Metal
// here: a frame is written into, or read from, the shared IOSurface directly.
// Everything runs on the main thread of the Syphon utility process (electron/syphon-host.js).
#import <Accelerate/Accelerate.h>
#import <Cocoa/Cocoa.h>
#import <IOSurface/IOSurface.h>
#import <Syphon/SyphonClientBase.h>
#import <Syphon/SyphonServerBase.h>
#import <Syphon/SyphonServerDirectory.h>
#import <Syphon/SyphonSubclassing.h>
#include <exception>
#include <map>
#include <vector>
#define NAPI_VERSION 8
#include "node-api/node_api.h"

static const size_t kMaxSide = 16384;

@interface ToolboxSyphonServer : SyphonServerBase {
  std::vector<uint8_t> _scratch;
}
/** There is a whole frame in the surface, so it can be announced (again). */
@property(nonatomic) BOOL hasFrame;
@end
@implementation ToolboxSyphonServer
// The process publishing is a helper of Electron's; people look for "Toolbox" in their lists.
- (NSDictionary<NSString *, id<NSCoding>> *)serverDescription {
  NSMutableDictionary *d = [[super serverDescription] mutableCopy];
  d[SyphonServerDescriptionAppNameKey] = @"Toolbox";
  return d;
}
/** Copies an RGBA picture (top row first) into the surface: BGRA, bottom row first, premultiplied. */
- (BOOL)send:(const uint8_t *)rgba width:(size_t)w height:(size_t)h {
  self.hasFrame = NO;
  try {
    _scratch.resize(w * h * 4);
  } catch (const std::exception &) {
    return NO;  // No memory for a picture this big right now.
  }
  IOSurfaceRef s = [self newSurfaceForWidth:w height:h options:nil];
  if (!s) return NO;
  BOOL ok = IOSurfaceLock(s, 0, NULL) == kIOReturnSuccess;
  if (ok) {
    vImage_Buffer from = {(void *)rgba, h, w, w * 4};
    // Worked out beside the surface: an app reading it right now must never see a half-converted picture.
    vImage_Buffer mid = {_scratch.data(), h, w, w * 4};
    vImage_Buffer to = {IOSurfaceGetBaseAddress(s), h, w, IOSurfaceGetBytesPerRow(s)};
    const uint8_t order[4] = {2, 1, 0, 3};
    ok = to.data && to.rowBytes >= w * 4 && vImageVerticalReflect_ARGB8888(&from, &mid, kvImageNoFlags) == kvImageNoError &&
         vImagePermuteChannels_ARGB8888(&mid, &mid, order, kvImageNoFlags) == kvImageNoError &&
         vImagePremultiplyData_BGRA8888(&mid, &to, kvImageNoFlags) == kvImageNoError;
    IOSurfaceUnlock(s, 0, NULL);
  }
  CFRelease(s);
  self.hasFrame = ok;
  if (ok) [self publish];
  return ok;
}
@end

struct Client {
  SyphonClientBase *client;
  bool got;
};
static std::map<uint32_t, ToolboxSyphonServer *> servers;
static std::map<uint32_t, Client> clients;
static uint32_t nextId = 1;

static napi_value fail(napi_env env, const char *why) {
  napi_throw_error(env, nullptr, why);
  return nullptr;
}
static napi_value boolean(napi_env env, bool b) {
  napi_value v;
  napi_get_boolean(env, b, &v);
  return v;
}
static napi_value number(napi_env env, uint32_t n) {
  napi_value v;
  napi_create_uint32(env, n, &v);
  return v;
}
static napi_value string(napi_env env, NSString *s) {
  napi_value v;
  const char *c = s.UTF8String ?: "";
  napi_create_string_utf8(env, c, NAPI_AUTO_LENGTH, &v);
  return v;
}
template <size_t N> struct Args {
  size_t n = N;
  napi_value v[N];
  Args(napi_env env, napi_callback_info info) { napi_get_cb_info(env, info, &n, v, nullptr, nullptr); }
  bool u32(napi_env env, size_t i, uint32_t *out) { return i < n && napi_get_value_uint32(env, v[i], out) == napi_ok; }
  NSString *str(napi_env env, size_t i) {
    size_t len = 0;
    if (i >= n || napi_get_value_string_utf8(env, v[i], nullptr, 0, &len) != napi_ok) return nil;
    NSMutableData *d = [NSMutableData dataWithLength:len + 1];
    napi_get_value_string_utf8(env, v[i], (char *)d.mutableBytes, len + 1, &len);
    return [NSString stringWithUTF8String:(const char *)d.bytes];
  }
};

/** Lets waiting notifications in: servers appearing and leaving arrive on the main run loop. */
static napi_value pump(napi_env env, napi_callback_info) {
  @autoreleasepool {
    for (int i = 0; i < 20 && CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0, true) == kCFRunLoopRunHandledSource; i++) {
    }
  }
  return nullptr;
}

static napi_value listServers(napi_env env, napi_callback_info) {
  @autoreleasepool {
    napi_value list;
    napi_create_array(env, &list);
    uint32_t i = 0;
    for (NSDictionary *d in [[SyphonServerDirectory sharedDirectory] servers]) {
      napi_value o;
      napi_create_object(env, &o);
      napi_set_named_property(env, o, "uuid", string(env, d[SyphonServerDescriptionUUIDKey]));
      napi_set_named_property(env, o, "name", string(env, d[SyphonServerDescriptionNameKey]));
      napi_set_named_property(env, o, "app", string(env, d[SyphonServerDescriptionAppNameKey]));
      napi_set_element(env, list, i++, o);
    }
    return list;
  }
}

static napi_value createServer(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    NSString *name = a.str(env, 0);
    ToolboxSyphonServer *s = [[ToolboxSyphonServer alloc] initWithName:name ?: @"" options:nil];
    if (!s) return fail(env, "Couldn't start a Syphon output");
    servers[nextId] = s;
    return number(env, nextId++);
  }
}

static napi_value renameServer(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<2> a(env, info);
    uint32_t id;
    if (a.u32(env, 0, &id) && servers.count(id)) servers[id].name = a.str(env, 1) ?: @"";
    return nullptr;
  }
}

static napi_value publish(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<4> a(env, info);
    uint32_t id, w, h;
    if (!a.u32(env, 0, &id) || !a.u32(env, 2, &w) || !a.u32(env, 3, &h) || !servers.count(id)) return boolean(env, false);
    if (!w || !h || w > kMaxSide || h > kMaxSide) return fail(env, "That picture is too large for Syphon");
    void *data = nullptr;
    size_t len = 0;
    bool buffer = false;
    napi_is_arraybuffer(env, a.v[1], &buffer);
    if (!buffer || napi_get_arraybuffer_info(env, a.v[1], &data, &len) != napi_ok || len < (size_t)w * h * 4) return fail(env, "The frame's bytes don't match its size");
    return boolean(env, [servers[id] send:(const uint8_t *)data width:w height:h]);
  }
}

/** Announces the last frame again, for a still picture whose receivers joined late. */
static napi_value republish(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    uint32_t id;
    if (a.u32(env, 0, &id) && servers.count(id) && servers[id].hasFrame) [servers[id] publish];
    return nullptr;
  }
}

static napi_value hasClients(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    uint32_t id;
    return boolean(env, a.u32(env, 0, &id) && servers.count(id) && servers[id].hasClients);
  }
}

static napi_value stopServer(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    uint32_t id;
    if (a.u32(env, 0, &id) && servers.count(id)) {
      [servers[id] stop];
      servers.erase(id);
    }
    return nullptr;
  }
}

/** 0 when that server has gone. */
static napi_value createClient(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    NSString *uuid = a.str(env, 0);
    for (NSDictionary *d in [[SyphonServerDirectory sharedDirectory] servers]) {
      if (![d[SyphonServerDescriptionUUIDKey] isEqualToString:uuid]) continue;
      // A handler makes the server send "new frame" messages; which frame is new is asked for in clientFrame.
      SyphonClientBase *c = [[SyphonClientBase alloc] initWithServerDescription:d options:nil newFrameHandler:^(id) {}];
      if (!c) break;
      clients[nextId] = {c, false};
      return number(env, nextId++);
    }
    return number(env, 0);
  }
}

static napi_value clientValid(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    uint32_t id;
    return boolean(env, a.u32(env, 0, &id) && clients.count(id) && clients[id].client.isValid);
  }
}

static bool readable(IOSurfaceRef s) {
  // Older Syphon apps leave the format unset; their pixels are BGRA all the same.
  const OSType format = IOSurfaceGetPixelFormat(s);
  return (format == kCVPixelFormatType_32BGRA || (format == 0 && IOSurfaceGetBytesPerElement(s) == 4)) && IOSurfaceGetBytesPerRow(s) >= IOSurfaceGetWidth(s) * 4;
}
/** The newest frame as RGBA (top row first, straight alpha), or null when there's nothing new. */
static napi_value clientFrame(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    uint32_t id;
    napi_value none;
    napi_get_null(env, &none);
    if (!a.u32(env, 0, &id) || !clients.count(id)) return none;
    Client &c = clients[id];
    if (c.got && !c.client.hasNewFrame) return none;
    IOSurfaceRef s = [c.client newSurface];
    if (!s) return none;
    size_t w = IOSurfaceGetWidth(s), h = IOSurfaceGetHeight(s);
    napi_value out = none;
    if (w && h && w <= kMaxSide && h <= kMaxSide && readable(s) && IOSurfaceLock(s, kIOSurfaceLockReadOnly, NULL) == kIOReturnSuccess) {
      void *data = nullptr;
      napi_value buffer;
      if (IOSurfaceGetBaseAddress(s) && napi_create_arraybuffer(env, w * h * 4, &data, &buffer) == napi_ok) {
        vImage_Buffer from = {IOSurfaceGetBaseAddress(s), h, w, IOSurfaceGetBytesPerRow(s)};
        vImage_Buffer to = {data, h, w, w * 4};
        const uint8_t order[4] = {2, 1, 0, 3};
        if (vImageVerticalReflect_ARGB8888(&from, &to, kvImageNoFlags) != kvImageNoError || vImagePermuteChannels_ARGB8888(&to, &to, order, kvImageNoFlags) != kvImageNoError ||
            vImageUnpremultiplyData_RGBA8888(&to, &to, kvImageNoFlags) != kvImageNoError)
          memset(data, 0, w * h * 4);
        napi_create_object(env, &out);
        napi_set_named_property(env, out, "width", number(env, (uint32_t)w));
        napi_set_named_property(env, out, "height", number(env, (uint32_t)h));
        napi_set_named_property(env, out, "data", buffer);
        c.got = true;
      }
      IOSurfaceUnlock(s, kIOSurfaceLockReadOnly, NULL);
    }
    CFRelease(s);
    return out;
  }
}

static napi_value stopClient(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    Args<1> a(env, info);
    uint32_t id;
    if (a.u32(env, 0, &id) && clients.count(id)) {
      [clients[id].client stop];
      clients.erase(id);
    }
    return nullptr;
  }
}

static napi_value init(napi_env env, napi_value exports) {
  const struct {
    const char *name;
    napi_callback fn;
  } all[] = {{"pump", pump}, {"servers", listServers}, {"createServer", createServer}, {"renameServer", renameServer}, {"publish", publish}, {"republish", republish}, {"hasClients", hasClients}, {"stopServer", stopServer}, {"createClient", createClient}, {"clientValid", clientValid}, {"clientFrame", clientFrame}, {"stopClient", stopClient}};
  for (const auto &f : all) {
    napi_value v;
    napi_create_function(env, f.name, NAPI_AUTO_LENGTH, f.fn, nullptr, &v);
    napi_set_named_property(env, exports, f.name, v);
  }
  return exports;
}
NAPI_MODULE(syphon, init)
