// A stand-in executable for reading Objective-C metadata in tests. Never run.
#import <Foundation/Foundation.h>

@interface PDFPageScrollView : NSObject {
    NSUInteger index;
    BOOL bookSketchLoaded;
    NSDictionary *mn_writingLoadedTarget;
}
@end

@implementation PDFPageScrollView
// Tests rename these to simulate newly introduced KVC overrides.
+ (BOOL)XccessInstanceVariablesDirectly { return NO; }
- (id)XalueForKey:(NSString *)key { return nil; }
- (NSUInteger)index { return index; }
- (NSDictionary *)mn_writingTargetSnapshot { return nil; }
- (NSDictionary *)mn_writingStateSnapshot { return nil; }
- (void)loadBookSketch {}
@end

int main(void) { return 0; }
