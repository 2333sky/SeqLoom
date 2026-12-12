// Load the loopback harness in a visible, ephemeral native web view.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface Runner : NSObject <WKNavigationDelegate>
@end
@implementation Runner
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)nav {
    [view callAsyncJavaScript:@"return await window.__runBench()" arguments:@{} inFrame:nil
        inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value, NSError *error) {
        NSData *json = value ? [NSJSONSerialization dataWithJSONObject:value options:0 error:&error] : nil;
        if (!json) { NSLog(@"%@", error); exit(1); }
        [NSFileHandle.fileHandleWithStandardOutput writeData:json];
        exit(0);
    }];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view { exit(1); }
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSURL *url = [NSURL URLWithString:@(argv[1])];
        if (![url.scheme isEqual:@"http"] || ![url.host isEqual:@"127.0.0.1"]) return 1;
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSRect frame = NSMakeRect(0, 0, 1280, 800);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:frame
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        WKWebView *browser = [[WKWebView alloc] initWithFrame:frame configuration:config];
        Runner *runner = [Runner new];
        browser.navigationDelegate = runner;
        window.title = @"SeqLoom WKWebView benchmark";
        window.contentView = browser;
        [window center];
        [window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        [browser loadRequest:[NSURLRequest requestWithURL:url]];
        [NSApp run];
    }
}
