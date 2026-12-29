cmake_minimum_required(VERSION 3.20)
project(loopsoar_screen_activity LANGUAGES CXX)

add_executable(screen-input-activity main.cpp activity.cpp)
target_compile_features(screen-input-activity PRIVATE cxx_std_20)
target_compile_definitions(screen-input-activity PRIVATE UNICODE _UNICODE NOMINMAX)
target_link_libraries(screen-input-activity PRIVATE user32)
